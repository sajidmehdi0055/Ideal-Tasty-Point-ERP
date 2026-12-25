import { range } from './sales-report.js';

/**
 * Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md T-7): the sale of the dine-in orders by waiter. Sale
 * and discount are the Sale report's for dine-in (8.2 S-1); money is a decimal string.
 */
type Money = string;
export const waitersQuerySchema = range({});
export interface WaitersQuery { from: string; to: string }

export interface WaiterFigures {
  orders: number;
  /** The guests written on those orders (`covers`); an order without any adds none. */
  guests: number;
  sale: Money; share: string | null;
  /** Sale ÷ orders, sale ÷ guests; null = "—". */
  per_order: Money | null; per_guest: Money | null;
  discounts: Money;
  /** 8.1 D-5: what was cancelled before payment on the waiter's orders, an order cancelled whole included. */
  cancelled: Money;
}
/** `waiter_id` null = "Waiter nahi likha". A closed waiter keeps his name (`active` false). */
export interface WaiterRow extends WaiterFigures { waiter_id: string | null; name: string | null; active: boolean | null }
export interface WaitersReport {
  from: string; to: string;
  /** Business dates held in the range, and whether one of them is still open. */
  days: number; open: boolean;
  rows: WaiterRow[]; total: WaiterFigures; server_time: string;
}

/** On the page, in its print and in its CSV. */
export const WAITER_NOTE = 'Waiter sirf Dine-in order par likha jata hai, is liye yeh report Dine-in ki hai aur total Sale report ke Dine-in ke barabar hai. Mehman = order par likhi tadaad.';
