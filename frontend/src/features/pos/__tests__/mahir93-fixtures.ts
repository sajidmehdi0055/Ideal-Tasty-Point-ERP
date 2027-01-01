import type { RiderPerformanceReport, RiderReturnedReport } from '../rider-hub/api';
import type { Dispatcher, DispatcherOrder, DispatcherRider, HandoverCandidate, RiderRow } from '../types';

/**
 * Mahir 9.3: the test data of the approved boards (docs/design/mahir-9.3). The server's clock is Thu 24 Dec 2026,
 * 8:00 PM in Karachi. Plain data with type imports only, so a script outside the tests can load it too.
 */
export const NOW = '2026-12-24T15:00:00.000Z';
/** `t(19, 5)`: 7:05 PM (Karachi) on 24 December. */
export const t = (hour: number, minute: number, day = 24) => new Date(Date.UTC(2026, 11, day, hour - 5, minute)).toISOString();

let serial = 0;
/** One hand-over: out at `out`, due after 45 minutes, received at `back` (OUT without it). */
export function hop(slip: string, order: number, area: string, out: string, back: string | null, more: Partial<DispatcherOrder> = {}): DispatcherOrder {
  serial += 1;
  const due = new Date(Date.parse(out) + 45 * 60_000).toISOString();
  const past = Math.floor((Date.parse(back ?? NOW) - Date.parse(due)) / 60_000);
  return {
    handover_id: `h${serial}`, slip_id: slip, slip_number: serial, order_id: `o${order}`, order_number: order, token_no: null, order_type: 'DELIVERY',
    customer_name: 'Sara Khan', customer_phone: '0321 7654321', delivery_address: 'House 9, Street 4', area: { id: area, name: area, name_ur: null },
    placed_at: out, ready_at: out, handed_at: out, delivered_at: null, delivered_by_name: null, due_at: due, back_at: back, closed_at: null,
    status: back ? 'SETTLED' : 'OUT', late: past > 0, late_minutes: Math.max(0, past), round_trip_minutes: back ? Math.floor((Date.parse(back) - Date.parse(out)) / 60_000) : null,
    delivery_minutes: null, paid_before: false, amount: '1234.00', to_collect: '1234.00', credit_amount: '0.00', carried: false, ...more,
  };
}
export const riderOf = (n: number, state: DispatcherRider['state'], average: number | null, orders: DispatcherOrder[]): DispatcherRider => ({
  rider: { id: `r${n}`, name: `Rider ${n}`, phone: `0300 000002${n}`, active: true }, state, trips: new Set(orders.map(order => order.slip_id)).size,
  avg_round_trip_minutes: average, orders_due: '4321.00', change_out: '500.00', outstanding: '4821.00', orders,
});
/** `n` received orders, one slip each, `minutes` long, in the afternoon. */
const earlier = (rider: number, n: number, minutes: number, last?: string) => Array.from({ length: n }, (_, i) => {
  const back = i === 0 && last ? last : t(13 + Math.floor(i / 2), (i % 2) * 20 + minutes - 20 > 59 ? 59 : (i % 2) * 20 + minutes - 20);
  return hop(`s${rider}-${i}`, 900 + rider * 20 + i, 'Area 2', new Date(Date.parse(back) - minutes * 60_000).toISOString(), back);
});

export const dispatcher = (riders?: DispatcherRider[], more: Partial<Dispatcher> = {}): Dispatcher => ({
  business_day_id: 'd24', business_date: '2026-12-24', day_open: true, avg_delivery_minutes: 25, delivered_count: 3, riders_out: 3, riders_back: 2, server_time: NOW,
  riders: riders ?? [
    // Out since 7:05 PM with two orders (due 7:48: 12 minutes late); back at 6:34 (on time) and 5:21 (late).
    riderOf(1, 'LATE', 44, [
      hop('s1-out', 1039, 'Area 1', t(19, 5), null, { due_at: t(19, 48), late_minutes: 12 }), hop('s1-out', 1041, 'Area 2', t(19, 5), null, { due_at: t(20, 5), late: false, late_minutes: 0 }),
      hop('s1-b', 1022, 'Area 1', t(17, 50), t(18, 34)), hop('s1-b', 1024, 'Area 1', t(17, 50), t(18, 34)), hop('s1-c', 1008, 'Area 4', t(16, 30), t(17, 21)),
      ...earlier(1, 8, 43),
    ]),
    riderOf(2, 'OUT', 38, [hop('s2-out', 1043, 'Area 3', t(19, 31), null), ...earlier(2, 9, 38)]),
    riderOf(3, 'OUT', 41, [hop('s3-out', 1044, 'Area 2', t(19, 40), null), hop('s3-out', 1046, 'Area 2', t(19, 40), null), hop('s3-out', 1047, 'Area 5', t(19, 40), null), ...earlier(3, 8, 41)]),
    riderOf(4, 'BACK', 45, earlier(4, 6, 45, t(19, 42))),
    riderOf(5, 'BACK', 40, earlier(5, 3, 40, t(19, 56))),
  ],
  ...more,
});

export const riderRows = (count = 5): RiderRow[] => Array.from({ length: count }, (_, i) => ({
  id: `r${i + 1}`, name: `Rider ${i + 1}`, phone: `0300 000002${i + 1}`, note: null, active: true, out_orders: 0, orders_due: '0.00', change_out: '0.00',
  outstanding: '0.00', oldest_handed_at: null, next_due_at: null, live_version: '5', debt: '0.00', away_orders: 0, away_since: null, returned_at: null,
}));

const waitingRow = (order_number: number, area: string, ready_at: string | null, more: Partial<HandoverCandidate> = {}): HandoverCandidate => ({
  id: `o${order_number}`, order_number, business_day_id: 'd24', token_no: null, order_type: 'DELIVERY', table_name: null, customer_name: 'Sara Khan', counter_name: 'POS 1',
  kitchen_status: 'READY', tickets_total: 1, tickets_ready: 1, items_total: '1234.00', grand_total: '1234.00', created_at: t(19, 0), ready_at, done_at: null, live_version: '1', payment_state: 'UNPAID',
  rider_id: null, pending_approval: null, order_reference: null, customer_id: null, waiter_id: null, waiter_name: null, covers: null, delivery_area_name: area, ...more,
});
export const WAITING = [waitingRow(1050, 'Area 3', t(19, 52)), waitingRow(1048, 'Area 1', t(19, 46)), waitingRow(1051, 'Area 1', t(19, 57)), waitingRow(1053, 'Area 2', t(19, 59))];

export const performance = (): RiderPerformanceReport => ({
  from: '2026-12-21', to: '2026-12-24',
  riders: ([[2, 64, 55, '85.9', 0, 37], [5, 31, 26, '83.9', 1, 39], [3, 58, 44, '75.9', 0, 42], [4, 47, 33, '70.2', 2, 45], [1, 71, 45, '63.4', 1, 48]] as const).map(
    ([n, settled, on_time, on_time_percent, returned, avg_round_trip_minutes]) => ({
      rider_id: `r${n}`, name: `Rider ${n}`, active: true, settled, on_time, late: settled - on_time, on_time_percent, returned, avg_round_trip_minutes,
    }),
  ),
});

export const returned = (): RiderReturnedReport => ({
  from: '2026-12-21', to: '2026-12-24', truncated: false,
  items: ([
    [1031, 1, 'Area 1', t(18, 10), t(18, 52), 'Customer ne lene se mana kiya'], [987, 4, 'Area 2', t(20, 40, 23), t(21, 25, 23), 'Pata ghalat tha, ghar nahi mila'],
    [951, 5, 'Area 3', t(14, 5, 22), t(14, 50, 22), 'Phone band'], [944, 4, 'Area 1', t(21, 15, 21), t(22, 2, 21), 'Order ghalat ban gaya tha'],
  ] as const).map(([order_number, n, area_name, handed_at, cancelled_at, reason]) => ({
    handover_id: `x${order_number}`, order_id: `o${order_number}`, order_number, rider_id: `r${n}`, rider_name: `Rider ${n}`, area_name, handed_at, cancelled_at, reason,
    cancelled_by_name: 'Manager 1',
  })),
});

export const DAYS = [
  { id: 'd24', business_date: '2026-12-24', status: 'OPEN', opened_at: t(11, 0), closed_at: null, order_count: 53, open_order_count: 8 },
  { id: 'd23', business_date: '2026-12-23', status: 'CLOSED', opened_at: t(11, 0, 23), closed_at: t(1, 0), order_count: 88, open_order_count: 0 },
];
