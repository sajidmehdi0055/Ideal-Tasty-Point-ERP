import { z } from 'zod';
import { cursorParam, encodeCursor } from '../../inventory/domain/paging.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { addMoney, average, range, share } from './sales-report.js';
import { idSchema } from './schemas.js';

/**
 * Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md): the queries, shapes and sums of
 * "Cancellations" (with the deleted drafts) and "Discounts". Money is a decimal string. No customer name, phone,
 * address or remark in any shape (P-1).
 */
type Money = string;

/* ---------- queries (3) ---------- */

export const CANCEL_VIEWS = ['summary', 'items', 'drafts'] as const;
export const DISCOUNT_VIEWS = ['summary', 'orders'] as const;
/** Rows of one page of a list. */
export const LIST_PAGE = 50;
/** `approved_by` of a discount given without asking (PKQ-10). */
export const SELF = 'self';

/** A moment as the database formats it for an answer (sql-time.ts); compared as text, never sent to the database. */
const moment = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
/** An id as the database writes it: every one a list can hold, whatever made it. */
const rowId = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
/** The last row of the page before: its moment, its id and, for the lines of one cancellation, the line's number. */
const cursor = cursorParam(z.tuple([moment, rowId, z.number().int().min(0)]));
export type ListCursor = [string, string, number];

const onlyFor = (keys: readonly string[], allowed: (view: string) => boolean) => (value: unknown, ctx: z.RefinementCtx) => {
  const query = value as Record<string, unknown>;
  if (allowed(String(query.view))) return;
  for (const key of keys) if (query[key] !== undefined) ctx.addIssue({ code: 'custom', path: [key], message: `${key} does not go with view=${String(query.view)}` });
};
/** The CSV of a list is the whole list: no page. */
const noPage = (value: unknown) => (value as { cursor?: unknown }).cursor === undefined;
const NO_PAGE = { path: ['cursor'], message: 'the CSV has no pages' };

export const cancellationsQuerySchema = range({
  view: z.enum(CANCEL_VIEWS), order_type: z.enum(ORDER_TYPES).optional(), scope: z.enum(['whole', 'items']).optional(), made: z.enum(['yes', 'no']).optional(),
  by: idSchema.optional(), cursor: cursor.optional(),
}).superRefine(onlyFor(['order_type', 'scope', 'made'], view => view !== 'drafts')).superRefine(onlyFor(['cursor'], view => view !== 'summary'));
export const cancellationsExportQuerySchema = cancellationsQuerySchema.refine(noPage, NO_PAGE);
export interface CancellationsQuery {
  view: (typeof CANCEL_VIEWS)[number]; from: string; to: string; order_type?: OrderType | undefined; scope?: 'whole' | 'items' | undefined; made?: 'yes' | 'no' | undefined;
  by?: string | undefined; cursor?: ListCursor | undefined;
}

export const discountsQuerySchema = range({
  view: z.enum(DISCOUNT_VIEWS), order_type: z.enum(ORDER_TYPES).optional(), free: z.literal('yes').optional(), by: idSchema.optional(),
  approved_by: z.union([z.literal(SELF), idSchema]).optional(), cursor: cursor.optional(),
}).superRefine(onlyFor(['cursor'], view => view === 'orders'));
export const discountsExportQuerySchema = discountsQuerySchema.refine(noPage, NO_PAGE);
export interface DiscountsQuery {
  view: (typeof DISCOUNT_VIEWS)[number]; from: string; to: string; order_type?: OrderType | undefined; free?: 'yes' | undefined; by?: string | undefined;
  approved_by?: string | undefined; cursor?: ListCursor | undefined;
}

/* ---------- shapes ---------- */

export interface Person { id: string; name: string }
interface Head {
  from: string; to: string;
  /** Business dates held in the range, and whether one of them is still open. */
  days: number; open: boolean;
  server_time: string;
}
/** A row of a table: `orders` are different orders, so the rows can add up to more than the total. */
export interface GroupRow {
  /** The user, the reason, the order type, the date; `yes` / `no` (made); `self`. */
  key: string;
  /** A person's name or the reason's most used spelling; null where the key says it. */
  name: string | null;
  orders: number;
  /** Items cancelled, or discounts given. */
  count: number;
  amount: Money; share: string | null; per_order: Money | null;
}
export type Totals = Omit<GroupRow, 'key' | 'name'>;
interface Paged<T> { rows: T[]; next_cursor: string | null }

interface CancellationsHead extends Head {
  /** Everybody who cancelled (view drafts: deleted a draft) in the range, whoever is chosen. */
  people: Person[];
}
interface CancelHead extends CancellationsHead {
  order_type: OrderType | null;
  /** C-1: made after the newest day closed and before another was opened: in no day and in no figure. Only when the range reaches that day. */
  pending: { orders: number; amount: Money } | null;
}
export interface CancelSummary extends CancelHead {
  view: 'summary';
  total: Totals;
  /** C-3: an order with both kinds counts once, as whole. */
  whole_orders: number; part_orders: number;
  made: { amount: Money; share: string | null };
  /** "Kul orders mein se": the orders written in the days of the range (with the order type). */
  written_orders: number; written_share: string | null;
  /** C-2; `dates` = the business days of those orders. */
  late: { orders: number; amount: Money; dates: string[] };
  by_person: GroupRow[]; by_reason: GroupRow[]; by_made: GroupRow[]; by_type: GroupRow[];
}
export interface CancelledItem {
  /** The cancelled line's own id. */
  id: string; order_id: string; order_number: number; token_no: number | null; order_type: OrderType; cancelled_at: string;
  whole: boolean; item: string; size: string | null; quantity: number; amount: Money; made: boolean;
  /** `approved_by` null = "Khud". */
  by: string; approved_by: string | null; reason: string; minutes: number;
  /** C-2: after the order's own day was closed; made with a refund. */
  late: boolean; refunded: boolean;
}
export interface CancelItems extends CancelHead, Paged<CancelledItem> {
  view: 'items';
  /** Of the whole list, not of the page. */
  total: { lines: number; orders: number; items: number; amount: Money };
}
export interface DeletedDraft {
  id: string; deleted_at: string; counter: string; order_type: OrderType; table: string | null;
  items: { quantity: number; name: string; size: string | null }[]; amount: Money;
  held_by: string; deleted_by: string; other_person: boolean; minutes: number;
}
export interface DeletedDrafts extends CancellationsHead, Paged<DeletedDraft> {
  view: 'drafts';
  total: { drafts: number; amount: Money };
  /** Who deleted the most, and how many were deleted by somebody else than who held them. */
  most: { name: string; drafts: number } | null; other_person: number;
}
export type CancellationsReport = CancelSummary | CancelItems | DeletedDrafts;

interface DiscountsHead extends Head {
  order_type: OrderType | null;
  /** Everybody who gave, and who approved, a counted discount in the range, whoever is chosen. */
  givers: Person[]; approvers: Person[];
  /** D-1: the total is the Sale report's Discount (no person and no "muft" filter); the page, its print and its CSV say so only then. */
  is_sale_total: boolean;
}
export interface DiscountsSummary extends DiscountsHead {
  view: 'summary';
  /** D-1: without the person and "muft" filters `amount` is the Sale report's Discount. */
  total: Totals;
  /** D-2: the Sale report's Items (with the order type), and the discount's share of it in %, two decimals. */
  sale_items: Money; sale_share: string | null;
  free: { orders: number; amount: Money };
  by_giver: GroupRow[]; by_approver: GroupRow[]; by_reason: GroupRow[]; by_type: GroupRow[]; by_day: GroupRow[];
}
export interface DiscountRow {
  id: string; order_id: string; order_number: number; token_no: number | null; order_type: OrderType; given_at: string;
  /** The item the discount is on; null = the whole bill. */
  item: string | null; size: string | null;
  /** What it is counted on (before the discount), the discount as given, and what it counts. */
  base: Money; kind: 'AMOUNT' | 'PERCENT'; value: string; amount: Money;
  free: boolean;
  by: string; approved_by: string | null; reason: string;
}
export interface DiscountOrders extends DiscountsHead, Paged<DiscountRow> {
  view: 'orders';
  total: { discounts: number; orders: number; amount: Money };
}
export type DiscountsReport = DiscountsSummary | DiscountOrders;

/* ---------- sums ---------- */

/** What every row of both reports is summed from; `count` = items cancelled, or 1 a discount. */
export interface Counted { order_id: string; amount: Money; count: number }
export const ordersOf = (rows: readonly { order_id: string }[]) => new Set(rows.map(x => x.order_id)).size;
export const amountOf = (rows: readonly { amount: Money }[]) => addMoney(rows.map(x => x.amount));

export function totalsOf(rows: readonly Counted[], whole: Money): Totals {
  const [orders, amount] = [ordersOf(rows), amountOf(rows)];
  return { orders, count: rows.reduce((sum, x) => sum + x.count, 0), amount, share: share(amount, whole), per_order: average(amount, orders) };
}
/** One row per key, most Rs first. */
export function groupRows<T extends Counted>(rows: readonly T[], keyOf: (x: T) => string, nameOf: (list: readonly T[]) => string | null = () => null): GroupRow[] {
  const whole = amountOf(rows);
  const groups = new Map<string, T[]>();
  for (const x of rows) {
    const key = keyOf(x);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(x);
  }
  return [...groups].map(([key, list]) => ({ key, name: nameOf(list), ...totalsOf(list, whole) }))
    .sort((a, b) => Number(b.amount) - Number(a.amount) || (a.name ?? '').localeCompare(b.name ?? '') || a.key.localeCompare(b.key));
}

/** C-4: a reason without letter case and repeated spaces. */
export const reasonKey = (reason: string) => reason.trim().replace(/\s+/g, ' ').toLowerCase();
/** Its most used spelling, each cancellation (or discount) counted once; the newest one on a tie (the rows are newest first). */
export function spellingOf(rows: readonly { reason: string; action_id: string }[]): string {
  const used = new Map<string, Set<string>>();
  for (const { reason, action_id: id } of rows) used.set(reason, (used.get(reason) ?? new Set()).add(id));
  return [...used].reduce((best, x) => (x[1].size > best[1].size ? x : best))[0];
}

export function peopleOf(list: readonly Person[]): Person[] {
  return [...new Map(list.map(x => [x.id, x.name]))].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const before = (a: ListCursor, b: ListCursor) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] < b[2]);
/** A page of rows that are newest first (equal times: the id down, then the line's number up); `limit` null = all of them. */
export function pageOf<T>(rows: readonly T[], keyOf: (x: T) => ListCursor, after: ListCursor | undefined, limit: number | null): Paged<T> {
  const left = after === undefined ? rows : rows.filter(x => before(after, keyOf(x)));
  if (limit === null || left.length <= limit) return { rows: [...left], next_cursor: null };
  const page = left.slice(0, limit);
  return { rows: page, next_cursor: encodeCursor(keyOf(page.at(-1)!)) };
}

/* ---------- notes: on the page, in its print and in its CSV ---------- */

export const CANCEL_NOTE = 'Cancel us din mein gina jata hai jis din cancel hua, order ke din mein nahi. "Ban chuka tha" = kitchen ne item "Ready" kar diya tha.';
export const ORDERS_NOTE = 'Ek order do rows mein aa sakta hai (do wajah ya do log), is liye rows ke orders jama karein to Total se zyada ho sakte hain; Total mein har order ek dafa gina gaya hai.';
export const DRAFT_NOTE = 'Draft = Counter par "Hold" kiya hua order jo kitchen ko kabhi nahi gaya. Is ka paisa sale ya cancel mein nahi gina jata; Rs us waqt ki qeemat hai. Jo draft din band hone par khud khatam hua, woh yahan nahi aata.';
export const SALE_TOTAL_NOTE = 'Total Sale report ke "Discount" ke barabar hai.';
export const DISCOUNT_NOTE = 'Jo discount de kar hata diya gaya ya jis ka order cancel ho gaya, woh nahi gina jata.';
