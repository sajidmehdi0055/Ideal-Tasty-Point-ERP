import type { OrderType } from '../order-types';
import type { Money } from '../types';
import type { Figures, ItemsReport, ItemsTotal, ReportColumn } from './item-sales-types';

/** Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md): the answers of the sale by hour, copied from backend/src/pos/domain/hour-sales.ts. */
export type HourView = 'order_type' | 'usual' | 'category' | 'item' | 'day';
export type Measure = 'amount' | 'quantity';

interface HoursHead {
  from: string;
  to: string;
  order_type: OrderType | null;
  /** Business dates held in the range. */
  days: number;
  open: boolean;
  server_time: string;
}
/** `amounts` follow the report's `columns`; `per_day` in view "day" only. */
export interface HourFigures {
  orders: number;
  sale: Money;
  share: string | null;
  average: Money | null;
  per_day: Money | null;
  amounts: Money[];
}
/** `hour`: the clock hour 0 to 23 in which the orders were written. */
export interface HourRow extends HourFigures {
  hour: number;
}
export interface HourSale extends HoursHead {
  view: 'order_type' | 'day';
  columns: ReportColumn[];
  rows: HourRow[];
  total: HourFigures;
  busiest: HourRow | null;
  quietest: HourRow | null;
  /** The four hours in a row with the highest sale. */
  rush: { first: number; last: number; sale: Money; share: string | null } | null;
  best_day: { date: string; sale: Money } | null;
}
/** Null = "—": the hour is still to come, or there is no usual day. */
export interface Compared {
  orders: number | null;
  usual_orders: string | null;
  orders_change: string | null;
  sale: Money | null;
  usual_sale: Money | null;
  difference: Money | null;
  change: string | null;
}
export interface UsualRow extends Compared {
  hour: number;
  so_far: Money | null;
  usual_so_far: Money | null;
  so_far_change: string | null;
}
export interface HourUsual extends HoursHead {
  view: 'usual';
  rows: UsualRow[];
  total: Compared;
  /** To the current hour while the day is open, else the whole day. */
  so_far: Compared;
  usual_dates: string[];
  current_hour: number | null;
  best: UsualRow | null;
  worst: UsualRow | null;
}
export interface HourItemRow extends Figures {
  key: string;
  category_id: string;
  kind: 'CATEGORY' | 'ITEM' | 'DEAL' | 'ADDON';
  name: string;
  category_name: string;
  departments: (string | null)[];
}
/** The columns of the rows and of the total are the `hours`. */
export interface HourItems extends HoursHead, Pick<ItemsReport, 'category_options' | 'department_options'> {
  view: 'category' | 'item';
  measure: Measure;
  hours: number[];
  rows: HourItemRow[];
  total: ItemsTotal;
  top: { name: string; quantity: number; amount: Money; hour: number } | null;
  busiest: { hour: number; quantity: number; amount: Money } | null;
}
export type HoursReport = HourSale | HourUsual | HourItems;

export interface HoursFilters {
  view: HourView;
  from: string;
  to: string;
  order_type?: OrderType | undefined;
  department_id?: string | undefined;
  category_id?: string | undefined;
  measure?: Measure | undefined;
}
