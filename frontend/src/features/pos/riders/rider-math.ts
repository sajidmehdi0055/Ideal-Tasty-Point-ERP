import { safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';
import { computeBill, fromPaisa, paisaOf } from '../money';
import { shortDate } from '../order/shared';
import type { BillSettings, ChangeOut, Money, PaymentMethod, PosOrder, RiderHandover, RiderRow, TaxGroup } from '../types';

/**
 * Rider sums on the screen (docs/engineering/pos-4-contract.md 5.2 – 5.4,
 * 14.1): string money, BigInt paisa, never floats. The server keeps the truth
 * (outstanding is derived there, never stored); these only show what a
 * request will send or what a dialog will ask for.
 */

/** Whole minutes `iso` lies in the past on the server's clock (`offsetMs` = server − device); 0 when not past. */
export function minutesPast(iso: string | null, offsetMs: number, now: number = Date.now()): number {
  if (!iso) return 0;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return 0;
  return Math.max(0, Math.floor((now + offsetMs - at) / 60_000));
}

/** 5.3: late when his earliest due time has passed (server clock). */
export function isLate(dueAt: string | null, offsetMs: number, now: number = Date.now()): boolean {
  if (!dueAt) return false;
  const at = Date.parse(dueAt);
  return !Number.isNaN(at) && at < now + offsetMs;
}

/** The methods a rider's money (and a bulk payment) may be taken by: active, not credit; cash first. */
export function receiveMethods(methods: readonly PaymentMethod[]): PaymentMethod[] {
  return methods
    .filter(method => method.active && method.kind !== 'CREDIT')
    .sort((a, b) => (a.kind === 'CASH' ? -1 : b.kind === 'CASH' ? 1 : a.sort_order - b.sort_order));
}

/** He is away with an order past its due time (the server gives `next_due_at` only for those). */
export const riderLate = (row: Pick<RiderRow, 'away_orders' | 'next_due_at'>, offsetMs: number, now?: number) => row.away_orders > 0 && isLate(row.next_due_at, offsetMs, now);

/** A rider who owes or has orders not received; he may be back (UI Counter 8): away = `away_orders > 0`. */
export function isOut(row: Pick<RiderRow, 'out_orders' | 'outstanding' | 'change_out'>): boolean {
  return row.out_orders > 0 || paisaOf(row.outstanding) > 0n || paisaOf(row.change_out) > 0n;
}

/** Riders panel order (14.4): riders out first, oldest hand-over first; then the others by name. */
export function riderOrder(a: RiderRow, b: RiderRow): number {
  const outA = isOut(a);
  const outB = isOut(b);
  if (outA !== outB) return outA ? -1 : 1;
  const ta = a.oldest_handed_at ?? '';
  const tb = b.oldest_handed_at ?? '';
  if (ta !== tb) return ta === '' ? 1 : tb === '' ? -1 : ta < tb ? -1 : 1;
  return a.name.localeCompare(b.name);
}

/** The amount the rider collects for an order now (5.2): nothing when paid, else items + the charge now + exclusive tax. */
export function amountDueNow(order: Pick<PosOrder, 'payment_state' | 'items_total' | 'delivery_charge'>, settings: Pick<BillSettings, 'tax'> | null): Money {
  if (order.payment_state === 'PAID') return '0.00';
  return computeBill(order.items_total, settings, order.delivery_charge ?? '0.00').total;
}

export function sumMoney(values: readonly (Money | bigint | null | undefined)[]): Money {
  let total = 0n;
  for (const value of values) total += typeof value === 'bigint' ? value : paisaOf(value ?? '0');
  return fromPaisa(total);
}

/** "Back by 14:30": the latest of now + each order's area minutes (the server stamps the real times, PKQ-40). */
export function backByIso(minutes: readonly number[], offsetMs: number, now: number = Date.now()): string | null {
  if (minutes.length === 0) return null;
  return new Date(now + offsetMs + Math.max(...minutes) * 60_000).toISOString();
}

/**
 * "from 12 Dec" for a hand-over of an earlier day than the open one (PKQ-43); null for the open day's.
 * `openDate` is the OPEN day's date, or (a screen without the start data) today's Asia/Karachi date on the server's clock.
 */
export function carriedFrom(businessDate: string, openDate: string | null): string | null {
  if (!businessDate || openDate === null) return null;
  return businessDate < openDate ? `from ${shortDate(businessDate)}` : null;
}

export type ReceiveMethodKind = 'CASH' | 'CARD' | 'ONLINE' | 'BANK';   // Mahir 1.9 D-9: + BANK

/** One ticked line of the receive dialog. */
export interface ReceiveLine {
  handover: Pick<RiderHandover, 'id' | 'amount_due' | 'digital_total' | 'paid_before'>;
  kind: ReceiveMethodKind;
  /** Mahir 11.3: the group of the method (without effect while one tax rate is in force). */
  group?: TaxGroup | undefined;
}

/** What is received for a hand-over: the slip's cash total, or its digital total when it was paid digitally (Mahir 11.3). */
export function receivedFor({ handover, group }: Pick<ReceiveLine, 'handover' | 'group'>): Money {
  if (handover.paid_before) return '0.00';
  return group === 'DIGITAL' && handover.digital_total ? handover.digital_total : handover.amount_due;
}

export interface ReceiveTotals {
  orders: Money; // Σ received for the ticked orders (amount_due; paid digitally the digital total)
  change: Money; // Σ change ticked
  cash: Money; // cash parts + change: what the cashier takes from the rider
  nonCash: Money; // card / online parts: "check the reference"
  expected: Money; // expected_total = orders + change (6.7)
}

/** 5.4: the totals of the ticked lines and change slips. */
export function receiveTotals(lines: readonly ReceiveLine[], change: readonly Pick<ChangeOut, 'amount'>[]): ReceiveTotals {
  let orders = 0n;
  let cash = 0n;
  let nonCash = 0n;
  for (const line of lines) {
    const amount = paisaOf(receivedFor(line));
    orders += amount;
    if (line.kind === 'CASH') cash += amount;
    else nonCash += amount;
  }
  let changeTotal = 0n;
  for (const slip of change) changeTotal += paisaOf(slip.amount);
  return {
    orders: fromPaisa(orders),
    change: fromPaisa(changeTotal),
    cash: fromPaisa(cash + changeTotal),
    nonCash: fromPaisa(nonCash),
    expected: fromPaisa(orders + changeTotal),
  };
}

/** Device setting "Print rider slip" (14.3, default on), beside POS-3's "Print receipt after payment". */
export const RIDER_SLIP_PRINT_KEY = 'pos.print_rider_slip';

function local(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function riderSlipPrintEnabled(): boolean {
  const store = local();
  return !(store && safeStorageGet(store, RIDER_SLIP_PRINT_KEY) === 'off');
}

export function setRiderSlipPrint(on: boolean): void {
  const store = local();
  if (store) safeStorageSet(store, RIDER_SLIP_PRINT_KEY, on ? 'on' : 'off');
}

/** Change quick buttons (14.3). */
export const CHANGE_QUICK = ['500.00', '1000.00', '2000.00'] as const;
/** O-11 typo guards. */
export const CHANGE_MAX = '100000.00';
export const SLIP_ORDERS_MAX = 10;
/** POS-3 free-text rules: 3 … 200 characters. */
export const REASON_MIN = 3;
export const REASON_MAX = 200;
