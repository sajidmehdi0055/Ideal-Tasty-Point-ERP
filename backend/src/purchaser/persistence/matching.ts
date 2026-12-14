import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import {
  poLineFigures, receiptLinesOfPoLine, receivedByPoLines, type PoLineFiguresRow, type ReceivedByPoLineRow,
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

/** A computed line over any row with the line's figures (the full row with labels, or the light row of the list). */
export interface Computed<B extends PoLineFiguresRow> {
  base: B;
  purchasers: { id: string; name: string }[];
  /** Purchasers with a RECEIVED purchase on this line (16 O-9). */
  receivedBy: Set<string>;
  ordered: bigint; bought: bigint; waiting: bigint; received: bigint; purchaserAmount: bigint; storeAmount: bigint;
  lastReview: LastReview | null;
  status: MatchStatus;
}
export type ComputedLine = Computed<ReceivedByPoLineRow>;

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
export const lineState = (line: Computed<PoLineFiguresRow>): string =>
  stateToken(line.ordered, line.bought, line.received, line.purchaserAmount, line.storeAmount, line.lastReview?.id ?? null);

export function stateToken(ordered: bigint, bought: bigint, received: bigint, purchaserAmount: bigint, storeAmount: bigint, lastReviewId: string | null): string {
  const text = [fromMicro(ordered), fromMicro(bought), fromMicro(received), paisaText(purchaserAmount), paisaText(storeAmount), lastReviewId ?? ''].join('|');
  return createHash('sha256').update(text).digest('hex');
}

/** Every current line of the given POs (those with a SUBMITTED / RECEIVED purchase only), with its labels, figures and status. */
export async function computeLines(client: Db, branchId: string, poIds: readonly string[]): Promise<ComputedLine[]> {
  return computeWith(client, branchId, poIds, receivedByPoLines);
}

/** computeLines over the rows of `read` (full rows with labels, or the light figures of the list). */
async function computeWith<B extends PoLineFiguresRow>(client: Db, branchId: string, poIds: readonly string[],
  read: (client: Db, branchId: string, poIds: readonly string[]) => Promise<B[]>): Promise<Computed<B>[]> {
  if (poIds.length === 0) return [];
  const sums = await purchaseSums(client, branchId, poIds);
  const withPurchases = new Set(sums.map(s => s.purchase_order_id));
  const lines = (await read(client, branchId, [...withPurchases])).filter(l => withPurchases.has(l.purchase_order_id));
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
export function toMatchRow(line: ComputedLine, auth: AuthContext): MatchRow {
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
  // Every line of the window is derived from the light figures (the summary counts them all); labels are read for the page only.
  const all = await computeWith(client, auth.branchId,
    await candidateOrders(client, auth.branchId, { ...query, purchase_order_id: undefined }, window.from), poLineFigures);
  const inWindow = all.filter(l => l.base.order_date >= window.from && l.base.order_date <= window.to);
  const summary = { needs_review: inWindow.filter(l => l.status === 'NEEDS_REVIEW').length };
  const after = (l: Computed<PoLineFiguresRow>) => {
    if (!query.cursor) return true;
    const [date, number, lineNo] = query.cursor;
    if (l.base.order_date !== date) return l.base.order_date < date;
    if (l.base.po_number !== number) return l.base.po_number < number;
    return l.base.line_no > lineNo;
  };
  const wanted = inWindow.filter(l => inStatus(l.status, query.status)
    && (!query.purchase_order_id || l.base.purchase_order_id === query.purchase_order_id)
    && (!query.purchaser_id || l.purchasers.some(p => p.id === query.purchaser_id))
    && after(l))
    // 8.9 order: PO order date desc, PO number desc, line no.
    .sort((a, b) => (a.base.order_date !== b.base.order_date ? (a.base.order_date < b.base.order_date ? 1 : -1)
      : a.base.po_number !== b.base.po_number ? (a.base.po_number < b.base.po_number ? 1 : -1) : a.base.line_no - b.base.line_no));
  const kept = wanted.slice(0, query.limit);
  const last = kept.at(-1);
  const next = wanted.length > query.limit && last
    ? Buffer.from(JSON.stringify([last.base.order_date, last.base.po_number, last.base.line_no]), 'utf8').toString('base64url') : null;
  const page = new Map((await computeLines(client, auth.branchId, kept.map(l => l.base.purchase_order_id)))
    .map(l => [l.base.purchase_order_line_id, l]));
  const rows = kept.map(l => {
    const full = page.get(l.base.purchase_order_line_id);
    if (!full) throw new Error(`Matching line ${l.base.purchase_order_line_id} vanished inside one snapshot`);
    return toMatchRow(full, auth);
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
