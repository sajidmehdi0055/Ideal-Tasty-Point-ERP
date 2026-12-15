import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { receiptLinesOfPoLine, receivedByPoLines, type ReceivedByPoLineRow } from '../../inventory/contracts/purchaser-reads.js';
import { fromMicro, money, paisaText, qty, toMicro, toPaisa } from '../domain/decimal.js';
import type { MatchingQuery } from '../domain/money-schemas.js';
import type { MatchDetail, MatchRow, MatchStatus } from '../domain/money-types.js';

/**
 * Matching of purchaser entries with store receipts (pur-2-contract.md 6.4):
 * derived per CURRENT PO line, never stored. Purchaser figures are summed by
 * pack over the PO's SUBMITTED / RECEIVED purchases; store figures come from
 * Inventory contract 5b. A line's status compares the current figures with
 * the latest review's. The list (8.9) derives the same figures and status in
 * one SQL statement over the SQL-level 5b functions (migration section 11).
 */
type Db = Pick<PoolClient, 'query'>;

export interface LastReview {
  id: string; outcome: 'ACCEPTED' | 'ADJUSTED'; reviewed_by_name: string; reviewed_at: Date;
  ordered: bigint; bought: bigint; received: bigint; purchaserAmount: bigint; storeAmount: bigint;
}

/** A computed line: the 5b row with labels and figures, the purchaser sums, the latest review and the status. */
export interface ComputedLine {
  base: ReceivedByPoLineRow;
  purchasers: { id: string; name: string }[];
  /** Purchasers with a RECEIVED purchase on this line (16 O-9). */
  receivedBy: Set<string>;
  ordered: bigint; bought: bigint; waiting: bigint; received: bigint; purchaserAmount: bigint; storeAmount: bigint;
  lastReview: LastReview | null;
  status: MatchStatus;
}
/** What a MatchRow is built from (the list builds it without the receivedBy set). */
export type MatchRowSource = Omit<ComputedLine, 'receivedBy'>;

interface PurchaseSum { purchase_order_id: string; pack_variant_id: string; status: 'SUBMITTED' | 'RECEIVED'; purchaser_id: string; name: string; quantity: string; amount: string }

/** Purchaser sums per PO, pack, status and purchaser (current revision lines; drafts and cancelled never count). */
async function purchaseSums(client: Db, branchId: string, poIds: readonly string[]): Promise<PurchaseSum[]> {
  return (await client.query<PurchaseSum>({
    name: 'pur2-match-purchase-sums',
    text: `SELECT s.purchase_order_id, s.pack_variant_id, s.status, s.purchaser_id, u.display_name AS name,
                  s.quantity::text AS quantity, s.amount::numeric(14,2)::text AS amount
           FROM (SELECT p.purchase_order_id, l.pack_variant_id, p.status, p.purchaser_id, sum(l.quantity) AS quantity, sum(l.amount) AS amount
                 FROM purchaser_purchase p
                 JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
                 WHERE p.purchase_order_id = ANY($1::uuid[]) AND p.branch_id = $2 AND p.status IN ('SUBMITTED', 'RECEIVED')
                 GROUP BY p.purchase_order_id, l.pack_variant_id, p.status, p.purchaser_id) s
           JOIN app_user u ON u.id = s.purchaser_id
           ORDER BY u.display_name, s.purchaser_id`,
    values: [[...new Set(poIds)], branchId],
  })).rows;
}

/** The latest review of each line of the given POs (append-only; the latest counts). */
async function lastReviews(client: Db, branchId: string, poIds: readonly string[]): Promise<Map<string, LastReview>> {
  if (poIds.length === 0) return new Map();
  const rows = (await client.query<{
    line: string; id: string; outcome: 'ACCEPTED' | 'ADJUSTED'; name: string; reviewed_at: Date; ordered: string; bought: string; received: string;
    pa: string; sa: string;
  }>({
    name: 'pur2-match-last-reviews',
    text: `SELECT DISTINCT ON (r.purchase_order_line_id) r.purchase_order_line_id AS line, r.id, r.outcome, u.display_name AS name, r.reviewed_at,
                  r.ordered_quantity::text AS ordered, r.bought_quantity::text AS bought, r.received_quantity::text AS received,
                  r.purchaser_amount::text AS pa, r.store_amount::text AS sa
           FROM purchaser_match_review r JOIN app_user u ON u.id = r.reviewed_by
           WHERE r.purchase_order_id = ANY($1::uuid[]) AND r.branch_id = $2
           ORDER BY r.purchase_order_line_id, r.reviewed_at DESC, r.id DESC`,
    values: [[...new Set(poIds)], branchId],
  })).rows;
  return new Map(rows.map(r => [r.line, {
    id: r.id, outcome: r.outcome, reviewed_by_name: r.name, reviewed_at: r.reviewed_at, ordered: toMicro(r.ordered), bought: toMicro(r.bought),
    received: toMicro(r.received), purchaserAmount: toPaisa(r.pa), storeAmount: toPaisa(r.sa),
  }]));
}

/** The line's state token (8.11 `state`); derived on use, as the list derives every line of its window but answers one page. */
export const lineState = (line: Pick<ComputedLine, 'ordered' | 'bought' | 'received' | 'purchaserAmount' | 'storeAmount' | 'lastReview'>): string =>
  stateToken(line.ordered, line.bought, line.received, line.purchaserAmount, line.storeAmount, line.lastReview?.id ?? null);

export function stateToken(ordered: bigint, bought: bigint, received: bigint, purchaserAmount: bigint, storeAmount: bigint, lastReviewId: string | null): string {
  const text = [fromMicro(ordered), fromMicro(bought), fromMicro(received), paisaText(purchaserAmount), paisaText(storeAmount), lastReviewId ?? ''].join('|');
  return createHash('sha256').update(text).digest('hex');
}

/** Every current line of the given POs (those with a SUBMITTED / RECEIVED purchase only), with its labels, figures and status. */
export async function computeLines(client: Db, branchId: string, poIds: readonly string[]): Promise<ComputedLine[]> {
  if (poIds.length === 0) return [];
  const sums = await purchaseSums(client, branchId, poIds);
  const withPurchases = new Set(sums.map(s => s.purchase_order_id));
  const lines = (await receivedByPoLines(client, branchId, [...withPurchases])).filter(l => withPurchases.has(l.purchase_order_id));
  const reviews = await lastReviews(client, branchId, [...withPurchases]);
  // Sums by PO and pack (one pass; a filter per line would be lines x sums).
  const byLine = new Map<string, PurchaseSum[]>();
  for (const sum of sums) {
    const lineKey = `${sum.purchase_order_id}|${sum.pack_variant_id}`;
    const list = byLine.get(lineKey);
    if (list) list.push(sum);
    else byLine.set(lineKey, [sum]);
  }
  // One pass per line, no intermediate arrays (the list derives every line of its window).
  return lines.map(base => {
    let bought = 0n;
    let waiting = 0n;
    let purchaserAmount = 0n;
    const receivedBy = new Set<string>();
    const purchasers: { id: string; name: string }[] = [];
    for (const sum of byLine.get(`${base.purchase_order_id}|${base.pack_variant_id}`) ?? []) {
      if (!purchasers.some(p => p.id === sum.purchaser_id)) purchasers.push({ id: sum.purchaser_id, name: sum.name });
      if (sum.status === 'RECEIVED') {
        bought += toMicro(sum.quantity);
        purchaserAmount += toPaisa(sum.amount);
        receivedBy.add(sum.purchaser_id);
      } else {
        waiting += toMicro(sum.quantity);
      }
    }
    const ordered = toMicro(base.ordered_quantity);
    const storeQty = toMicro(base.received_quantity);
    const storeAmount = toPaisa(base.received_value);
    const last = reviews.get(base.purchase_order_line_id) ?? null;
    let status: MatchStatus;
    if (receivedBy.size === 0) status = 'WAITING';
    else if (storeQty === bought && storeAmount === purchaserAmount) status = 'MATCHED';
    else if (last && last.ordered === ordered && last.bought === bought && last.received === storeQty && last.purchaserAmount === purchaserAmount
      && last.storeAmount === storeAmount) status = 'REVIEWED';
    else status = 'NEEDS_REVIEW';
    return {
      base, purchasers, receivedBy, ordered, bought, waiting, received: storeQty, purchaserAmount, storeAmount, lastReview: last, status,
    };
  });
}

/** 8.2 MatchRow; the amount keys only with purchase.view (absent otherwise). */
export function toMatchRow(line: MatchRowSource, auth: AuthContext): MatchRow {
  const b = line.base;
  const row: MatchRow = {
    purchase_order_line_id: b.purchase_order_line_id, purchase_order_id: b.purchase_order_id, po_number: b.po_number, order_date: b.order_date,
    supplier_name: b.supplier_name, item_name: b.item_name, item_name_ur: b.item_name_ur, item_code: b.item_code, brand_name: b.brand_name,
    pack_label: b.pack_label, purchasers: line.purchasers,
    ordered_quantity: fromMicro(line.ordered), bought_quantity: fromMicro(line.bought), waiting_quantity: fromMicro(line.waiting),
    received_quantity: fromMicro(line.received), difference_quantity: fromMicro(line.received - line.bought),
    status: line.status, state: lineState(line),
    last_review: line.lastReview ? {
      id: line.lastReview.id, outcome: line.lastReview.outcome, reviewed_by_name: line.lastReview.reviewed_by_name,
      reviewed_at: line.lastReview.reviewed_at.toISOString(),
    } : null,
  };
  if (hasPermission(auth, 'purchase.view')) {
    row.purchaser_amount = paisaText(line.purchaserAmount);
    row.store_amount = paisaText(line.storeAmount);
    row.difference_amount = paisaText(line.storeAmount - line.purchaserAmount);
  }
  return row;
}

/** One row of the 8.9 statement: the branch's NEEDS_REVIEW count, and (when the page is not empty) one page line. */
interface PageRow {
  needs_review: number;
  purchase_order_line_id: string | null; purchase_order_id: string; po_number: string; order_date: string; line_no: number; pack_variant_id: string;
  ordered: string; received: string; received_value: string; bought: string; waiting: string; purchaser_amount: string; status: MatchStatus;
  review_id: string | null; review_outcome: 'ACCEPTED' | 'ADJUSTED'; reviewed_at: Date; reviewed_by_name: string;
  r_ordered: string; r_bought: string; r_received: string; r_purchaser_amount: string; r_store_amount: string;
  purchasers: { id: string; name: string }[] | null;
  label_line_id: string | null; po_status: string; supplier_name: string; item_id: string; item_name: string; item_name_ur: string | null;
  item_code: string; brand_name: string; pack_label: string; po_rate: string | null;
}

/**
 * 8.9 in ONE statement: the 5b figures of every current line of the branch's
 * POs ordered in the window, through Inventory's SQL-level read contract
 * inventory_po_line_received (migration section 11; inlined by the planner);
 * only POs with a SUBMITTED / RECEIVED purchase (a purchase is never dated
 * before its PO, PUR-1 guard, so those of the window's POs are dated on or
 * after its start); the purchaser sums by PO and pack; the latest review per
 * line; the status of 6.4 (exactly as computeLines); the window's NEEDS_REVIEW
 * count; one keyset page (order date desc, PO number desc, line no) and its
 * labels and figures of the page's lines through inventory_po_line_details.
 * Purchaser SQL names no Inventory table.
 */
const MATCHING_PAGE_SQL = `WITH fig AS (
  SELECT * FROM inventory_po_line_received($1, $2::date, $3::date)
), packs AS (
  SELECT p.purchase_order_id, l.pack_variant_id,
         COALESCE(sum(l.quantity) FILTER (WHERE p.status = 'RECEIVED'), 0) AS bought,
         COALESCE(sum(l.amount) FILTER (WHERE p.status = 'RECEIVED'), 0) AS purchaser_amount,
         bool_or(p.status = 'RECEIVED') AS any_received,
         bool_or(p.purchaser_id = $6::uuid) AS has_purchaser
  FROM purchaser_purchase p
  JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
  WHERE p.branch_id = $1 AND p.status IN ('SUBMITTED', 'RECEIVED') AND p.purchased_on >= $2::date
  GROUP BY p.purchase_order_id, l.pack_variant_id
), orders AS (
  SELECT DISTINCT p.purchase_order_id FROM purchaser_purchase p
  WHERE p.branch_id = $1 AND p.status IN ('SUBMITTED', 'RECEIVED') AND p.purchased_on >= $2::date
), reviews AS (
  SELECT DISTINCT ON (r.purchase_order_line_id) r.purchase_order_line_id, r.id,
         r.ordered_quantity, r.bought_quantity, r.received_quantity, r.purchaser_amount, r.store_amount
  FROM purchaser_match_review r
  WHERE r.purchase_order_id IN (SELECT o.purchase_order_id FROM orders o) AND r.branch_id = $1
  ORDER BY r.purchase_order_line_id, r.reviewed_at DESC, r.id DESC
), lines AS (
  -- Narrow on purpose (speed): the page's figures are read again below for its lines only, in the same snapshot.
  SELECT f.purchase_order_id, f.po_number, f.order_date, f.purchase_order_line_id, f.line_no, f.pack_variant_id,
         COALESCE(k.has_purchaser, false) AS has_purchaser, rv.id AS review_id,
         CASE
           WHEN NOT COALESCE(k.any_received, false) THEN 'WAITING'
           WHEN f.received_quantity = k.bought AND f.received_value = k.purchaser_amount THEN 'MATCHED'
           WHEN rv.id IS NOT NULL AND rv.ordered_quantity = f.ordered_quantity AND rv.bought_quantity = k.bought
                AND rv.received_quantity = f.received_quantity AND rv.purchaser_amount = k.purchaser_amount
                AND rv.store_amount = f.received_value THEN 'REVIEWED'
           ELSE 'NEEDS_REVIEW'
         END AS status
  FROM fig f
  JOIN orders o ON o.purchase_order_id = f.purchase_order_id
  LEFT JOIN packs k ON k.purchase_order_id = f.purchase_order_id AND k.pack_variant_id = f.pack_variant_id
  LEFT JOIN reviews rv ON rv.purchase_order_line_id = f.purchase_order_line_id
), page AS (
  SELECT * FROM lines x
  WHERE ($4::text = 'ALL' OR x.status = $4 OR ($4 = 'DIFFERENCE' AND x.status IN ('NEEDS_REVIEW', 'REVIEWED')))
    AND ($5::uuid IS NULL OR x.purchase_order_id = $5)
    AND ($6::uuid IS NULL OR x.has_purchaser)
    AND ($7::text IS NULL OR to_char(x.order_date, 'YYYY-MM-DD') COLLATE "C" < $7
         OR (to_char(x.order_date, 'YYYY-MM-DD') = $7
             AND (x.po_number COLLATE "C" < $8::text OR (x.po_number = $8 AND x.line_no > $9::int))))
  ORDER BY x.order_date DESC, x.po_number COLLATE "C" DESC, x.line_no
  LIMIT $10
)
SELECT s.needs_review,
       pg.purchase_order_line_id, pg.purchase_order_id, pg.po_number, to_char(pg.order_date, 'YYYY-MM-DD') AS order_date, pg.line_no,
       pg.pack_variant_id, pg.status,
       d.ordered_quantity::text AS ordered, d.received_quantity::text AS received, d.received_value::text AS received_value,
       ps.bought::text AS bought, ps.waiting::text AS waiting, ps.purchaser_amount::text AS purchaser_amount,
       (SELECT json_agg(json_build_object('id', u.id, 'name', u.display_name) ORDER BY u.display_name, u.id)
          FROM app_user u WHERE u.id = ANY (ps.purchaser_ids)) AS purchasers,
       pg.review_id, rv.outcome AS review_outcome, rv.reviewed_at, ru.display_name AS reviewed_by_name, rv.ordered_quantity::text AS r_ordered,
       rv.bought_quantity::text AS r_bought, rv.received_quantity::text AS r_received, rv.purchaser_amount::text AS r_purchaser_amount,
       rv.store_amount::text AS r_store_amount,
       d.purchase_order_line_id AS label_line_id, d.status AS po_status, d.supplier_name, d.item_id, d.item_name, d.item_name_ur,
       d.item_code, d.brand_name, d.pack_label, d.po_rate::text AS po_rate
FROM (SELECT count(*) FILTER (WHERE status = 'NEEDS_REVIEW')::int AS needs_review FROM lines) s
LEFT JOIN page pg ON true
LEFT JOIN inventory_po_line_details($1, ARRAY(SELECT purchase_order_line_id FROM page)) d ON d.purchase_order_line_id = pg.purchase_order_line_id
LEFT JOIN LATERAL (
  -- The same purchases as packs, for this page line.
  SELECT COALESCE(sum(l.quantity) FILTER (WHERE p.status = 'RECEIVED'), 0) AS bought,
         COALESCE(sum(l.quantity) FILTER (WHERE p.status = 'SUBMITTED'), 0) AS waiting,
         COALESCE(sum(l.amount) FILTER (WHERE p.status = 'RECEIVED'), 0) AS purchaser_amount,
         array_agg(DISTINCT p.purchaser_id) AS purchaser_ids
  FROM purchaser_purchase p
  JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
  WHERE p.purchase_order_id = pg.purchase_order_id AND l.pack_variant_id = pg.pack_variant_id
    AND p.branch_id = $1 AND p.status IN ('SUBMITTED', 'RECEIVED') AND p.purchased_on >= $2::date
) ps ON pg.purchase_order_line_id IS NOT NULL
LEFT JOIN purchaser_match_review rv ON rv.id = pg.review_id
LEFT JOIN app_user ru ON ru.id = rv.reviewed_by
ORDER BY pg.order_date DESC, pg.po_number COLLATE "C" DESC, pg.line_no`;

/** 8.9: one page of the matching list and the branch's NEEDS_REVIEW count in the same window (one statement). */
export async function matchingPage(client: Db, auth: AuthContext, query: MatchingQuery, window: { from: string; to: string }):
  Promise<{ rows: MatchRow[]; next_cursor: string | null; summary: { needs_review: number } }> {
  const [cursorDate, cursorNumber, cursorLine] = query.cursor ?? [null, null, null];
  // Unnamed on purpose: planned with this request's window each time (a cached generic plan cannot see the window size).
  const result = (await client.query<PageRow>({
    text: MATCHING_PAGE_SQL,
    values: [auth.branchId, window.from, window.to, query.status, query.purchase_order_id ?? null, query.purchaser_id ?? null,
      cursorDate, cursorNumber, cursorLine, query.limit + 1],
  })).rows;
  const summary = { needs_review: result[0]?.needs_review ?? 0 };
  const lines = result.filter(r => r.purchase_order_line_id !== null);
  const kept = lines.slice(0, query.limit);
  const last = kept.at(-1);
  const next = lines.length > query.limit && last
    ? Buffer.from(JSON.stringify([last.order_date, last.po_number, last.line_no]), 'utf8').toString('base64url') : null;
  const rows = kept.map(r => {
    if (r.label_line_id === null) throw new Error(`Matching line ${r.purchase_order_line_id} has no labels inside one statement`);
    const line: MatchRowSource = {
      base: {
        purchase_order_id: r.purchase_order_id, po_number: r.po_number, order_date: r.order_date, status: r.po_status, supplier_name: r.supplier_name,
        purchase_order_line_id: r.purchase_order_line_id!, line_no: r.line_no, item_id: r.item_id, item_name: r.item_name,
        item_name_ur: r.item_name_ur, item_code: r.item_code, brand_name: r.brand_name, pack_variant_id: r.pack_variant_id, pack_label: r.pack_label,
        ordered_quantity: r.ordered, po_rate: r.po_rate, received_quantity: r.received, received_value: r.received_value,
      },
      purchasers: r.purchasers ?? [],
      ordered: toMicro(r.ordered), bought: toMicro(r.bought), waiting: toMicro(r.waiting), received: toMicro(r.received),
      purchaserAmount: toPaisa(r.purchaser_amount), storeAmount: toPaisa(r.received_value),
      lastReview: r.review_id === null ? null : {
        id: r.review_id, outcome: r.review_outcome, reviewed_by_name: r.reviewed_by_name, reviewed_at: r.reviewed_at,
        ordered: toMicro(r.r_ordered), bought: toMicro(r.r_bought), received: toMicro(r.r_received),
        purchaserAmount: toPaisa(r.r_purchaser_amount), storeAmount: toPaisa(r.r_store_amount),
      },
      status: r.status,
    };
    return toMatchRow(line, auth);
  });
  return { rows, next_cursor: next, summary };
}

/** One computed line of the PO (null when it is not a current line of a branch PO with purchaser entries). */
export async function computedLine(client: Db, branchId: string, poId: string, poLineId: string): Promise<ComputedLine | null> {
  return (await computeLines(client, branchId, [poId])).find(l => l.base.purchase_order_line_id === poLineId) ?? null;
}

/** 8.10 MatchDetail of a computed line. */
export async function matchDetail(client: Db, auth: AuthContext, line: ComputedLine): Promise<MatchDetail> {
  const withPrices = hasPermission(auth, 'purchase.view');
  const withAdjustment = withPrices || hasPermission(auth, 'purchaser.account.view_all');
  const purchases = (await client.query<{
    id: string; purchase_number: string; purchaser_id: string; name: string; status: 'SUBMITTED' | 'RECEIVED'; quantity: string; rate: string;
    amount: string; goods_receipt_id: string | null;
  }>({
    name: 'pur2-match-detail-purchases',
    text: `SELECT p.id, p.purchase_number, p.purchaser_id, u.display_name AS name, p.status, l.quantity::text AS quantity, l.rate::text AS rate,
                  l.amount::text AS amount, p.received_goods_receipt_id AS goods_receipt_id
           FROM purchaser_purchase p
           JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
           JOIN app_user u ON u.id = p.purchaser_id
           WHERE p.purchase_order_id = $1 AND p.branch_id = $2 AND p.status IN ('SUBMITTED', 'RECEIVED') AND l.pack_variant_id = $3
           ORDER BY p.submitted_at, p.id`,
    values: [line.base.purchase_order_id, auth.branchId, line.base.pack_variant_id],
  })).rows;
  const receipts = await receiptLinesOfPoLine(client, auth.branchId, line.base.purchase_order_line_id);
  const reviews = (await client.query<{
    id: string; outcome: 'ACCEPTED' | 'ADJUSTED'; note: string | null; name: string; reviewed_at: Date;
    purchaser_name: string | null; amount: string | null; reason: string | null;
  }>({
    name: 'pur2-match-detail-reviews',
    text: `SELECT r.id, r.outcome, r.note, u.display_name AS name, r.reviewed_at, pu.display_name AS purchaser_name, e.amount::text AS amount, e.reason
           FROM purchaser_match_review r
           JOIN app_user u ON u.id = r.reviewed_by
           LEFT JOIN purchaser_cash_entry e ON e.id = r.cash_entry_id
           LEFT JOIN app_user pu ON pu.id = e.purchaser_id
           WHERE r.purchase_order_line_id = $1 AND r.branch_id = $2
           ORDER BY r.reviewed_at DESC, r.id DESC`,
    values: [line.base.purchase_order_line_id, auth.branchId],
  })).rows;
  return {
    ...toMatchRow(line, auth),
    purchases: purchases.map(p => ({
      id: p.id, purchase_number: p.purchase_number, purchaser_id: p.purchaser_id, purchaser_name: p.name, status: p.status, quantity: qty(p.quantity),
      ...(withPrices ? { rate: money(p.rate), amount: money(p.amount) } : {}), goods_receipt_id: p.goods_receipt_id,
    })),
    receipts: receipts.map(r => ({
      goods_receipt_id: r.goods_receipt_id, receipt_number: r.receipt_number, received_at: r.received_at.toISOString(), quantity: qty(r.quantity),
      ...(withPrices ? { rate: money(r.rate) } : {}),
    })),
    reviews: reviews.map(r => ({
      id: r.id, outcome: r.outcome, note: r.note, reviewed_by_name: r.name, reviewed_at: r.reviewed_at.toISOString(),
      adjustment: r.outcome === 'ADJUSTED' && r.reason !== null ? {
        purchaser_name: r.purchaser_name ?? '', ...(withAdjustment && r.amount !== null ? { amount: paisaText(toPaisa(r.amount)) } : {}), reason: r.reason,
      } : null,
    })),
  };
}
