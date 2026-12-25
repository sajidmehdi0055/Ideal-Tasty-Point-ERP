import type { OrderType } from '../order-types';
import type { Money } from '../types';

/**
 * Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md): the answers of "Kitchen aur delivery ka waqt"
 * and of the Waiter report, copied from backend/src/pos/domain/order-times.ts and waiter-sales.ts. Every time is whole
 * minutes; null = no time ("—"). No answer holds a customer's name, phone or address.
 */
export type TimingView = 'summary' | 'groups' | 'orders';
export type Stage = 'kitchen' | 'wait' | 'road' | 'total';

/** Today's limits, for every day of the range. Late = the limit is reached (seconds >= limit x 60), within = below it. */
export interface Limits {
  kitchen_minutes: number;
  delivery_minutes: number;
}
/** `orders` of `of` have no such time. */
export interface Untimed {
  orders: number;
  of: number;
}
interface TimingHead {
  from: string;
  to: string;
  order_type: OrderType | null;
  days: number;
  orders: number;
  limits: Limits;
  not_ready: Untimed;
  not_delivered: Untimed;
  server_time: string;
}
export interface StageAverages {
  kitchen: number | null;
  wait: number | null;
  road: number | null;
}
export interface TypeRow extends StageAverages {
  order_type: OrderType;
  orders: number;
  total: number | null;
  longest: number | null;
}
export interface TimingSummary extends TimingHead {
  view: 'summary';
  kitchen: { average: number | null; orders: number };
  door: { average: number | null; orders: number; within: number; over: number; longest: number | null };
  /** Orders per band: 0–10, 11–20, 21–30, 31–40, 41–50, over 50. */
  bands: { kitchen: number[]; door: number[] };
  by_type: TypeRow[];
  total: StageAverages & { orders: number; longest: number | null };
}
export interface DepartmentRow {
  department_id: string | null;
  name: string | null;
  tickets: number;
  timed: number;
  average: number | null;
  longest: number | null;
  over: number;
  share: string | null;
}
export interface DeliveryRow extends StageAverages {
  /** Null = no area, or not handed to a rider. */
  id: string | null;
  name: string | null;
  orders: number;
  delivered: number;
  door: number | null;
  within: number;
  share: string | null;
}
export interface TimingGroups extends TimingHead {
  view: 'groups';
  departments: DepartmentRow[];
  departments_total: DepartmentRow;
  areas: DeliveryRow[];
  riders: DeliveryRow[];
  delivery_total: DeliveryRow;
}
export interface TimedOrder extends StageAverages {
  id: string;
  order_number: number;
  token_no: number | null;
  order_type: OrderType;
  written_at: string;
  total: number | null;
  area: string | null;
  rider: string | null;
  late_department: string | null;
}
export interface TimingOrders extends TimingHead {
  view: 'orders';
  stage: Stage;
  /** The minutes asked, else the limit of the stage; null = neither (wait and road have no limit), nothing is listed. By the total: delivery orders only. */
  over: number | null;
  rows: TimedOrder[];
  next_cursor: string | null;
  listed: number;
  timed: number;
  share: string | null;
  longest: { minutes: number; order_number: number; token_no: number | null; area: string | null } | null;
  slowest: { stage: Exclude<Stage, 'total'>; orders: number } | null;
}
export type TimingReport = TimingSummary | TimingGroups | TimingOrders;
export interface TimingFilters {
  view: TimingView;
  from: string;
  to: string;
  order_type?: OrderType | undefined;
  stage?: Stage | undefined;
  over?: string | undefined;
}

export interface WaiterFigures {
  orders: number;
  guests: number;
  sale: Money;
  share: string | null;
  per_order: Money | null;
  per_guest: Money | null;
  discounts: Money;
  cancelled: Money;
}
/** `waiter_id` null = "Waiter nahi likha"; `active` false = a closed waiter. */
export interface WaiterRow extends WaiterFigures {
  waiter_id: string | null;
  name: string | null;
  active: boolean | null;
}
export interface WaitersReport {
  from: string;
  to: string;
  days: number;
  open: boolean;
  rows: WaiterRow[];
  total: WaiterFigures;
  server_time: string;
}
