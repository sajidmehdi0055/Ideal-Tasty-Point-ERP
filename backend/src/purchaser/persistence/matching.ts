import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import {
  receiptLinesOfPoLine, receivedByPoLines, type ReceivedByPoLineRow,
} from '../../inventory/contracts/purchaser-reads.js';
import { fromMicro, money, paisaText, qty, toMicro, toPaisa } from '../domain/decimal.js';
import type { MatchingQuery } from '../domain/money-schemas.js';
import type { MatchDetail, MatchRow, MatchStatus } from '../domain/money-types.js';

/**
 * Matching of purchaser entries with store receipts (pur-2-contract.md 6.4):
 * derived per CURRENT PO line, never stored. Purchaser figures are summed by
 * pack over the PO's SUBMITTED / RECEIVED purchases; store figures come from
 * Inventory contract 5b. A line's status compares the current figures with
 * the latest review's.
 */
type Db = Pick<PoolClient, 'query'>;

export interface LastReview {
  id: string; outcome: 'ACCEPTED' | 'ADJUSTED'; reviewed_by_name: string; reviewed_at: Date;
  ordered: bigint; bought: bigint; received: bigint; purchaserAmount: bigint; storeAmount: bigint;
}

export interface ComputedLine {
  base: ReceivedByPoLineRow;
  purchasers: { id: string; name: string }[];
  /** Purchasers with a RECEIVED purchase on this line (16 O-9). */
  receivedBy: Set<string>;
  ordered: bigint; bought: bigint; waiting: bigint; received: bigint; purchaserAmount: bigint; storeAmount: bigint;
  lastReview: LastReview | null;
  status: MatchStatus; state: string;
}

interface PurchaseSum { purchase_order_id: string; pack_variant_id: string; status: 'SUBMITTED' | 'RECEIVED'; purchaser_id: string; name: string; quantity: string; amount: string }

/** Purchaser sums per PO, pack, status and purchaser (current revision lines; drafts and cancelled never count). */
async function purchaseSums(client: Db, branchId: string, poIds: readonly string[]): Promise<PurchaseSum[]> {
  return (await client.query<PurchaseSum>({
    name: 'pur2-match-purchase-sums',
    text: `SELECT p.purchase_order_id, l.pack_variant_id, p.status, p.purchaser_id, u.display_name AS name,
                  sum(l.quantity)::text AS quantity, sum(l.amount)::numeric(14,2)::text AS amount
           FROM purchaser_purchase p
           JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
           JOIN app_user u ON u.id = p.purchaser_id
           WHERE p.purchase_order_id = ANY($1::uuid[]) AND p.branch_id = $2 AND p.status IN ('SUBMITTED', 'RECEIVED')
           GROUP BY p.purchase_order_id, l.pack_variant_id, p.status, p.purchaser_id, u.display_name
           ORDER BY u.display_name, p.purchaser_id`,
    values: [[...new Set(poIds)], branchId],
  })).rows;
}

/** The latest review of each line (append-only; the latest counts). */
async function lastReviews(client: Db, lineIds: readonly string[]): Promise<Map<string, LastReview>> {
  if (lineIds.length === 0) return new Map();
  const rows = (await client.query<{
    line: string; id: string; outcome: 'ACCEPTED' | 'ADJUSTED'; name: string; reviewed_at: Date; ordered: string; bought: string; received: string;
    pa: string; sa: string;
  }>({
    name: 'pur2-match-last-reviews',
    text: `SELECT DISTINCT ON (r.purchase_order_line_id) r.purchase_order_line_id AS line, r.id, r.outcome, u.display_name AS name, r.reviewed_at,
                  r.ordered_quantity::text AS ordered, r.bought_quantity::text AS bought, r.received_quantity::text AS received,
                  r.purchaser_amount::text AS pa, r.store_amount::text AS sa
           FROM purchaser_match_review r JOIN app_user u ON u.id = r.reviewed_by
           WHERE r.purchase_order_line_id = ANY($1::uuid[])
           ORDER BY r.purchase_order_line_id, r.reviewed_at DESC, r.id DESC`,
    values: [[...new Set(lineIds)]],
  })).rows;
  return new Map(rows.map(r => [r.line, {
    id: r.id, outcome: r.outcome, reviewed_by_name: r.name, reviewed_at: r.reviewed_at, ordered: toMicro(r.ordered), bought: toMicro(r.bought),
    received: toMicro(r.received), purchaserAmount: toPaisa(r.pa), storeAmount: toPaisa(r.sa),
  }]));
}

export function stateToken(ordered: bigint, bought: bigint, received: bigint, purchaserAmount: bigint, storeAmount: bigint, lastReviewId: string | null): string {
  const text = [fromMicro(ordered), fromMicro(bought), fromMicro(received), paisaText(purchaserAmount), paisaText(storeAmount), lastReviewId ?? ''].join('|');
  return createHash('sha256').update(text).digest('hex');
}

/** Every current line of the given POs (those with a SUBMITTED / RECEIVED purchase only), with its figures and status. */
export async function computeLines(client: Db, branchId: string, poIds: readonly string[]): Promise<ComputedLine[]> {
  if (poIds.length === 0) return [];
  const sums = await purchaseSums(client, branchId, poIds);
  const withPurchases = new Set(sums.map(s => s.purchase_order_id));
  const lines = (await receivedByPoLines(client, branchId, [...withPurchases])).filter(l => withPurchases.has(l.purchase_order_id));
  const reviews = await lastReviews(client, lines.map(l => l.purchase_order_line_id));
  return lines.map(base => {
    const mine = sums.filter(s => s.purchase_order_id === base.purchase_order_id && s.pack_variant_id === base.pack_variant_id);
    const received = mine.filter(s => s.status === 'RECEIVED');
    const bought = received.reduce((sum, s) => sum + toMicro(s.quantity), 0n);
    const waiting = mine.filter(s => s.status === 'SUBMITTED').reduce((sum, s) => sum + toMicro(s.quantity), 0n);
    const purchaserAmount = received.reduce((sum, s) => sum + toPaisa(s.amount), 0n);
    const ordered = toMicro(base.ordered_quantity);
    const storeQty = toMicro(base.received_quantity);
    const storeAmount = toPaisa(base.received_value);
    const purchasers = [...new Map(mine.map(s => [s.purchaser_id, { id: s.purchaser_id, name: s.name }])).values()];
    const last = reviews.get(base.purchase_order_line_id) ?? null;
    let status: MatchStatus;
    if (received.length === 0) status = 'WAITING';
    else if (storeQty === bought && storeAmount === purchaserAmount) status = 'MATCHED';
    else if (last && last.ordered === ordered && last.bought === bought && last.received === storeQty && last.purchaserAmount === purchaserAmount
      && last.storeAmount === storeAmount) status = 'REVIEWED';
    else status = 'NEEDS_REVIEW';
    return {
      base, purchasers, receivedBy: new Set(received.map(s => s.purchaser_id)), ordered, bought, waiting, received: storeQty, purchaserAmount,
      storeAmount, lastReview: last, status, state: stateToken(ordered, bought, storeQty, purchaserAmount, storeAmount, last?.id ?? null),
    };
  });
}

/** 8.2 MatchRow; the amount keys only with purchase.view (absent otherwise). */
export function toMatchRow(line: ComputedLine, auth: AuthContext): MatchRow {
  const b = line.base;
  const row: MatchRow = {
    purchase_order_line_id: b.purchase_order_line_id, purchase_order_id: b.purchase_order_id, po_number: b.po_number, order_date: b.order_date,
    supplier_name: b.supplier_name, item_name: b.item_name, item_name_ur: b.item_name_ur, item_code: b.item_code, brand_name: b.brand_name,
    pack_label: b.pack_label, purchasers: line.purchasers,
    ordered_quantity: fromMicro(line.ordered), bought_quantity: fromMicro(line.bought), waiting_quantity: fromMicro(line.waiting),
    received_quantity: fromMicro(line.received), difference_quantity: fromMicro(line.received - line.bought),
    status: line.status, state: line.state,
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

/** 8.9: the PO ids with a SUBMITTED / RECEIVED purchase whose purchase date can fall in the window (a purchase is never dated before its PO). */
async function candidateOrders(client: Db, branchId: string, query: MatchingQuery, from: string): Promise<string[]> {
  return (await client.query<{ id: string }>({
    name: 'pur2-match-candidates',
    text: `SELECT DISTINCT purchase_order_id AS id FROM purchaser_purchase
           WHERE branch_id = $1 AND status IN ('SUBMITTED', 'RECEIVED') AND purchased_on >= $2::date AND ($3::uuid IS NULL OR purchase_order_id = $3)`,
    values: [branchId, from, query.purchase_order_id ?? null],
  })).rows.map(r => r.id);
}

const inStatus = (status: MatchStatus, wanted: MatchingQuery['status']) => wanted === 'ALL' || status === wanted
  || (wanted === 'DIFFERENCE' && (status === 'NEEDS_REVIEW' || status === 'REVIEWED'));

/** 8.9: one page of the matching list and the branch's NEEDS_REVIEW count in the same window. */
export async function matchingPage(client: Db, auth: AuthContext, query: MatchingQuery, window: { from: string; to: string }):
  Promise<{ rows: MatchRow[]; next_cursor: string | null; summary: { needs_review: number } }> {
  const all = await computeLines(client, auth.branchId, await candidateOrders(client, auth.branchId, { ...query, purchase_order_id: undefined }, window.from));
  const inWindow = all.filter(l => l.base.order_date >= window.from && l.base.order_date <= window.to);
  const summary = { needs_review: inWindow.filter(l => l.status === 'NEEDS_REVIEW').length };
  const after = (l: ComputedLine) => {
    if (!query.cursor) return true;
    const [date, number, lineNo] = query.cursor;
    if (l.base.order_date !== date) return l.base.order_date < date;
    if (l.base.po_number !== number) return l.base.po_number < number;
    return l.base.line_no > lineNo;
  };
  const wanted = inWindow.filter(l => inStatus(l.status, query.status)
    && (!query.purchase_order_id || l.base.purchase_order_id === query.purchase_order_id)
    && (!query.purchaser_id || l.purchasers.some(p => p.id === query.purchaser_id))
    && after(l));
  const kept = wanted.slice(0, query.limit);
  const last = kept.at(-1);
  const next = wanted.length > query.limit && last
    ? Buffer.from(JSON.stringify([last.base.order_date, last.base.po_number, last.base.line_no]), 'utf8').toString('base64url') : null;
  return { rows: kept.map(l => toMatchRow(l, auth)), next_cursor: next, summary };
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
