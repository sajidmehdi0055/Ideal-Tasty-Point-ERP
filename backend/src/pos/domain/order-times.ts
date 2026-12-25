import { z } from 'zod';
import { cursorParam } from '../../inventory/domain/paging.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { range } from './sales-report.js';
import { idSchema } from './schemas.js';

/**
 * Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md): the queries and shapes of "Kitchen aur delivery ka
 * waqt". Every time is whole minutes, rounded down (T-2); null = no time ("—"). No customer field in any shape (T-6).
 */
export const TIMING_VIEWS = ['summary', 'groups', 'orders'] as const;
export type TimingView = (typeof TIMING_VIEWS)[number];
/** T-1: written to ready; ready to given; given to the door; written to given (no rider) or to the door (rider). */
export const STAGES = ['kitchen', 'wait', 'road', 'total'] as const;
export type Stage = (typeof STAGES)[number];
export const TIMING_PAGE = 50;
export const OVER_MAX = 1440;

/** A whole number 0 to 1440 as the address carries it. */
const overParam = z.string().regex(/^[0-9]{1,4}$/, 'over must be whole minutes').transform(Number).pipe(z.number().int().min(0).max(OVER_MAX));
/** Seconds of the stage (the database's own text) and the order id. */
const cursor = cursorParam(z.tuple([z.string().regex(/^[0-9]{1,9}(\.[0-9]{1,6})?$/), idSchema]));

export const timingQuerySchema = range({
  view: z.enum(TIMING_VIEWS), order_type: z.enum(ORDER_TYPES).optional(), stage: z.enum(STAGES).optional(), over: overParam.optional(), cursor: cursor.optional(),
}).superRefine((value, ctx) => {
  const query = value as unknown as TimingQuery;
  if (query.view === 'orders') return;
  for (const key of ['stage', 'over', 'cursor'] as const) {
    if (query[key] !== undefined) ctx.addIssue({ code: 'custom', path: [key], message: `${key} goes with view=orders only` });
  }
});
/** The CSV of the list is the whole list: no page. */
export const timingExportQuerySchema = timingQuerySchema.refine(value => (value as unknown as TimingQuery).cursor === undefined, { path: ['cursor'], message: 'the CSV has no pages' });
export interface TimingQuery {
  view: TimingView; from: string; to: string; order_type?: OrderType | undefined; stage?: Stage | undefined; over?: number | undefined; cursor?: [string, string] | undefined;
}

/** T-4: the upper edge of each band but the last ("over 50"). */
export const BAND_EDGES = [10, 20, 30, 40, 50] as const;
export const BANDS = BAND_EDGES.length + 1;

/** T-5: today's limits, for every day of the range. `delivery_minutes` null = not set. */
export interface Limits { kitchen_minutes: number; delivery_minutes: number | null }
/** T-2: `orders` of `of` have no such time. */
export interface Untimed { orders: number; of: number }

interface TimingHead {
  from: string; to: string; order_type: OrderType | null;
  /** Business dates held in the range; orders of them not cancelled whole (T-3). */
  days: number; orders: number;
  limits: Limits;
  /** "Tayyar nahi dabaya" (of all orders) and "Delivered nahi dabaya" (of the delivery orders). */
  not_ready: Untimed; not_delivered: Untimed;
  server_time: string;
}

/** Averages (of the seconds) of the orders that have that time. */
export interface StageAverages { kitchen: number | null; wait: number | null; road: number | null }
export interface TypeRow extends StageAverages { order_type: OrderType; orders: number; total: number | null; longest: number | null }
export interface TimingSummary extends TimingHead {
  view: 'summary';
  kitchen: { average: number | null; orders: number };
  /** Written to the door, of the delivery orders with a Delivered time; `within` and `over` null without a delivery limit. */
  door: { average: number | null; orders: number; within: number | null; over: number | null; longest: number | null };
  /** T-4: orders per band; kitchen = all order types, door = delivery. */
  bands: { kitchen: number[]; door: number[] };
  by_type: TypeRow[];
  /** A total over order types mixes two kinds of total time: it has none. */
  total: StageAverages & { orders: number; longest: number | null };
}

export interface DepartmentRow {
  department_id: string | null; name: string | null;
  /** Tickets of the orders, and those with a Ready time; the figures are of the timed ones. */
  tickets: number; timed: number; average: number | null; longest: number | null;
  /** Over the kitchen limit, and its share of the timed tickets. */
  over: number; share: string | null;
}
export interface DeliveryRow extends StageAverages {
  /** The area or the rider; null = none on the order ("Area nahi likha", "Rider ko nahi diya"). */
  id: string | null; name: string | null;
  orders: number; delivered: number; door: number | null;
  /** Within the delivery limit and its share of the delivered; null without a limit. */
  within: number | null; share: string | null;
}
export interface TimingGroups extends TimingHead {
  view: 'groups';
  departments: DepartmentRow[]; departments_total: DepartmentRow;
  areas: DeliveryRow[]; riders: DeliveryRow[]; delivery_total: DeliveryRow;
}

export interface TimedOrder extends StageAverages {
  id: string; order_number: number; token_no: number | null; order_type: OrderType; written_at: string; total: number | null;
  area: string | null; rider: string | null;
  /** The department whose ticket was ready last. */
  late_department: string | null;
}
export interface TimingOrders extends TimingHead {
  view: 'orders'; stage: Stage;
  /** The minutes asked, else the limit of the stage; null = neither: nothing is listed. */
  over: number | null;
  rows: TimedOrder[]; next_cursor: string | null;
  /** Of the whole list, not of the page: how many, of how many orders with that time. */
  listed: number; timed: number; share: string | null;
  longest: { minutes: number; order_number: number; token_no: number | null; area: string | null } | null;
  /** The stage that is the longest one in the most listed orders. */
  slowest: { stage: Exclude<Stage, 'total'>; orders: number } | null;
}
export type TimingReport = TimingSummary | TimingGroups | TimingOrders;

/** The limit a stage is judged by: kitchen by the kitchen limit, the total by the delivery limit; wait and road have none. */
export const limitOf = (stage: Stage, limits: Limits): number | null => (stage === 'kitchen' ? limits.kitchen_minutes : stage === 'total' ? limits.delivery_minutes : null);

/** T-5: on the page, in its print and in its CSV. */
export const LIMITS_NOTE = 'Hadein aaj ki setting se hain aur muddat ke har din par wahi lagti hain; had badlein to purane dinon ka hisaab bhi nayi had se banta hai.';
export const MINUTES_NOTE = 'Minute poore gine jate hain (10 min 59 sec = 10). Har ausat sirf un orders ka hai jin ka woh waqt likha gaya. Cancel orders shamil nahi.';
