import { karachiDayKey } from '../../../lib/format';
import { clock, dayMonth } from '../reports/sales-format';
import { isLate, minutesPast } from '../riders/rider-math';
import type { Dispatcher, DispatcherOrder, RiderRow } from '../types';

/** Mahir 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md 2): the figures of the hub from the Dispatcher read. No money. */
export interface Clock { offsetMs: number; now: number }

/** Out with its rider: not received and no return written (UI Counter 8). */
const away = (order: DispatcherOrder) => order.status === 'OUT' && order.back_at === null;
/** An order out past its due time is late as time passes, not only when the list was read (the rule of the late alert). */
const lateNow = (order: DispatcherOrder, { offsetMs, now }: Clock) => order.late || (away(order) && isLate(order.due_at, offsetMs, now));
const lateMinutes = (order: DispatcherOrder, { offsetMs, now }: Clock) =>
  Math.max(1, order.late_minutes ?? 0, away(order) ? minutesPast(order.due_at, offsetMs, now) : 0);
const mostLate = (orders: readonly DispatcherOrder[], at: Clock) => Math.max(0, ...orders.filter(order => lateNow(order, at)).map(order => lateMinutes(order, at)));
const latest = (times: readonly (string | null)[]) => times.reduce<string | null>((a, b) => (b !== null && (a === null || Date.parse(b) > Date.parse(a)) ? b : a), null);
const length = (order: DispatcherOrder) => (order.back_at === null ? [] : [Date.parse(order.back_at) - Date.parse(order.handed_at)]);

/** "7:05 PM"; with its date when that is not the day of `beside` ("23 Dec, 7:05 PM"). */
export const timeBeside = (iso: string, beside: string) => (karachiDayKey(iso) === karachiDayKey(beside) ? clock(iso) : `${dayMonth(iso)}, ${clock(iso)}`);

// --- Abhi (R-2, R-3) ------------------------------------------------------------------------------------------

export interface RiderNow {
  id: string; name: string; phone: string;
  state: 'LATE' | 'OUT' | 'BACK' | 'NONE';
  /** Minutes past the earliest due time (LATE). */
  late: number;
  /** Out since his first hand-over still out; back since his last return; null when not known. */
  since: string | null;
  out: number; delivered: number; average: number | null;
}
const RANK = { LATE: 0, OUT: 1, BACK: 2, NONE: 3 } as const;
/** R-3: received, or out and marked Delivered; of today's hand-overs only. */
const reached = (order: DispatcherOrder) => !order.carried && (order.status === 'SETTLED' || (order.status === 'OUT' && order.delivered_at !== null));

/** The Dispatcher's riders and the active ones without a hand-over today. */
export function ridersNow(data: Dispatcher, active: readonly Pick<RiderRow, 'id' | 'name' | 'phone'>[], at: Clock): RiderNow[] {
  const rows = data.riders.map(({ rider, orders, avg_round_trip_minutes: average }): RiderNow => {
    const out = orders.filter(away);
    const late = mostLate(out, at);
    return {
      id: rider.id, name: rider.name, phone: rider.phone, state: late > 0 ? 'LATE' : out.length > 0 ? 'OUT' : 'BACK', late,
      since: out.length > 0 ? out.map(order => order.handed_at).reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b)) : latest(orders.map(order => order.back_at)),
      out: out.length, delivered: orders.filter(reached).length, average,
    };
  });
  const seen = new Set(rows.map(row => row.id));
  const idle = active.filter(rider => !seen.has(rider.id))
    .map(({ id, name, phone }): RiderNow => ({ id, name, phone, state: 'NONE', late: 0, since: null, out: 0, delivered: 0, average: null }));
  return [...rows, ...idle].sort((a, b) => RANK[a.state] - RANK[b.state] || a.name.localeCompare(b.name));
}

/** The day's average out-to-back of every rider together, rounded as the Dispatcher rounds each rider's. */
export function averageRound(data: Dispatcher): number | null {
  const all = data.riders.flatMap(rider => rider.orders).filter(order => !order.carried).flatMap(length);
  return all.length === 0 ? null : Math.round(all.reduce((a, b) => a + b, 0) / all.length / 60_000);
}

// --- Trips (R-7) ----------------------------------------------------------------------------------------------

export interface Trip {
  slipId: string; riderName: string; handedAt: string; out: boolean;
  /** The latest return once none is out; null while out, or when no return is known. */
  backAt: string | null;
  orders: number[]; areas: string[];
  /** 0: on time. */
  late: number;
  minutes: number | null;
}

/** One trip per rider slip of the day (never one carried from an earlier day), the newest first. */
export function tripsOf(data: Dispatcher, at: Clock, riderId?: string): Trip[] {
  return data.riders
    .filter(rider => riderId === undefined || rider.rider.id === riderId)
    .flatMap(({ rider, orders }) => {
      const slips = new Map<string, DispatcherOrder[]>();
      for (const order of orders) if (!order.carried) slips.set(order.slip_id, [...(slips.get(order.slip_id) ?? []), order]);
      return [...slips].map(([slipId, mine]): Trip => {
        const handedAt = mine[0]!.handed_at;
        const out = mine.some(away);
        const backAt = out ? null : latest(mine.map(order => order.back_at));
        return {
          slipId, riderName: rider.name, handedAt, out, backAt, orders: mine.map(order => order.order_number), areas: [...new Set(mine.map(order => order.area.name))],
          late: mostLate(mine, at), minutes: backAt === null ? null : Math.max(0, Math.floor((Date.parse(backAt) - Date.parse(handedAt)) / 60_000)),
        };
      });
    })
    .sort((a, b) => Date.parse(b.handedAt) - Date.parse(a.handedAt) || (a.slipId < b.slipId ? 1 : -1));
}
