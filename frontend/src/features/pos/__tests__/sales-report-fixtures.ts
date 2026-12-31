import type { PackReport, RegistersReport, ShiftBrief, ZReport } from '../reports/sales-types';

/** Mahir 8.1: the made-up figures of the approved design (docs/design/mahir-8.1/*.dc.html). */
export const SHIFTS: ShiftBrief[] = [
  { shift_id: 's1', business_date: '2026-12-20', counter_id: 'c1', counter_name: 'POS 1', cashier_id: 'u1', cashier_name: 'Ali', status: 'CLOSED' },
  { shift_id: 's2', business_date: '2026-12-20', counter_id: 'c2', counter_name: 'POS 2', cashier_id: 'u2', cashier_name: 'Bilal', status: 'CLOSED' },
  { shift_id: 's3', business_date: '2026-12-20', counter_id: 'c3', counter_name: 'POS 3', cashier_id: 'u3', cashier_name: 'Hamza', status: 'CLOSED' },
];
const DAY = { id: 'd1', business_date: '2026-12-20', status: 'CLOSED' as const, opened_at: '2026-12-20T04:00:00.000000Z', closed_at: '2026-12-20T21:40:00.000000Z' };
const sales = (orders: number, items: string, discounts: string, delivery: string, sale: string, share: string, average: string | null) => ({
  orders, items_sent: items, cancelled: '0.00', items, discounts, delivery_charges: delivery, tax: '0.00', sale, share, average,
});
const NO_CASH = { other_in: '0.00', rider_change_back: '0.00', rider_debt: '0.00', other_out: '0.00', rider_change_out: '0.00' };

export function zReport(change: Partial<ZReport> = {}): ZReport {
  return {
    from: '2026-12-20', to: '2026-12-20', days: [DAY], chosen: false, shift_count: 3, shift_options: SHIFTS,
    total: { ...sales(200, '198300.00', '3000.00', '4700.00', '200000.00', '100.0', '1000.00'), items_sent: '201900.00', cancelled: '3600.00' },
    by_order_type: [
      { order_type: 'DINE_IN', ...sales(40, '48000.00', '1000.00', '0.00', '47000.00', '23.5', '1175.00') },
      { order_type: 'TAKEAWAY', ...sales(60, '42500.00', '500.00', '0.00', '42000.00', '21.0', '700.00') },
      { order_type: 'DELIVERY', ...sales(96, '96800.00', '1500.00', '4700.00', '100000.00', '50.0', '1041.67') },
      { order_type: 'MARKET_DELIVERY', ...sales(4, '11000.00', '0.00', '0.00', '11000.00', '5.5', '2750.00') },
      { order_type: 'CAR_SERVICE', ...sales(0, '0.00', '0.00', '0.00', '0.00', '0.0', null) },
    ],
    refunds: '1200.00',
    payments: [
      { kind: 'METHOD', name: 'Cash', method_kind: 'CASH', count: 168, amount: '164000.00' },
      { kind: 'METHOD', name: 'JazzCash', method_kind: 'ONLINE', count: 15, amount: '18000.00' },
      { kind: 'METHOD', name: 'Card', method_kind: 'CARD', count: 5, amount: '8000.00' },
      { kind: 'METHOD', name: 'Credit (udhaar)', method_kind: 'CREDIT', count: 8, amount: '7000.00' },
      { kind: 'WITH_RIDER', name: null, method_kind: null, count: 4, amount: '3000.00' },
    ],
    not_paid: null,
    slip_tax_difference: '0.00',
    cancelled: {
      whole: { orders: 2, made: '800.00', not_made: '1100.00', total: '1900.00' }, part: { orders: 3, made: '500.00', not_made: '1200.00', total: '1700.00' },
      total: { orders: 5, made: '1300.00', not_made: '2300.00', total: '3600.00' },
    },
    cash: {
      ...NO_CASH, opening: '15000.00', cash_sales: '164000.00', collections: '6000.00', refunds: '1200.00', expenses: '4800.00', handover: '150000.00', expected: '29000.00',
      expenses_by_head: [{ head_id: 'h1', head_name: 'Gas', net: '2500.00' }, { head_id: 'h2', head_name: 'Sabzi', net: '1500.00' }, { head_id: 'h3', head_name: 'Riksha', net: '800.00' }],
      counted: '28900.00', difference: '-100.00', closed_difference: '-100.00', open_shifts: 0,
    },
    departments: [
      { department_id: 'p', name: 'Pizza', quantity: 64, amount: '80000.00', share: '40.3' }, { department_id: 'f', name: 'Fast food', quantity: 240, amount: '60000.00', share: '30.3' },
      { department_id: null, name: null, quantity: 5, amount: '58300.00', share: '29.4' },
    ],
    departments_total: { quantity: 309, amount: '198300.00' }, server_time: '2026-12-20T21:42:00.000000Z', ...change,
  };
}

const register = (index: number, opening: string, sale: [string, string, string, string], drawer: [string, string, string, string, string, string, string]) => ({
  ...SHIFTS[index]!, ...NO_CASH, opened_at: '2026-12-20T04:05:00.000000Z', closed_at: '2026-12-20T21:20:00.000000Z', closed_by_name: SHIFTS[index]!.cashier_name,
  sale_cash: sale[0], sale_card: sale[1], sale_credit: sale[2], sale: sale[3], opening, cash_sales: sale[0], collections: drawer[0], refunds: drawer[1], expenses: drawer[2],
  handover: drawer[3], expected: drawer[4], counted: drawer[5], difference: drawer[6], close_note: null as string | null, reviewed_by_name: null, review_note: null,
});
export function registersReport(change: Partial<RegistersReport> = {}): RegistersReport {
  return {
    from: '2026-12-20', to: '2026-12-20', days: [DAY],
    rows: [
      register(0, '5000.00', ['70000.00', '12000.00', '3000.00', '85000.00'], ['4000.00', '700.00', '3000.00', '65000.00', '10300.00', '10300.00', '0.00']),
      { ...register(1, '5000.00', ['58000.00', '9000.00', '4000.00', '71000.00'], ['2000.00', '500.00', '1000.00', '52000.00', '11500.00', '11400.00', '-100.00']), close_note: 'Khulla dene mein ghalti' },
      register(2, '5000.00', ['36000.00', '5000.00', '0.00', '41000.00'], ['0.00', '0.00', '800.00', '33000.00', '7200.00', '7200.00', '0.00']),
    ],
    totals: {
      ...NO_CASH, opening: '15000.00', cash_sales: '164000.00', collections: '6000.00', refunds: '1200.00', expenses: '4800.00', handover: '150000.00', expected: '29000.00',
      sale_cash: '164000.00', sale_card: '26000.00', sale_credit: '7000.00', sale: '197000.00', counted: '28900.00', difference: '-100.00',
    },
    shift_options: SHIFTS, with_rider: { orders: 4, amount: '3000.00' }, server_time: '2026-12-20T21:42:00.000000Z', ...change,
  };
}

const figures = (sale: string, orders: number, average: string, types: [number, number, number, number, number]) => ({
  sale, orders, average, by_type: { DINE_IN: types[0], TAKEAWAY: types[1], DELIVERY: types[2], MARKET_DELIVERY: types[3], CAR_SERVICE: types[4] },
});
export function packReport(change: Partial<PackReport> = {}): PackReport {
  return {
    date: '2026-12-20', status: 'CLOSED', week_date: '2026-12-13', month_date: '2026-11-20',
    day: figures('200000.00', 200, '1000.00', [40, 60, 96, 4, 0]), week: figures('190000.00', 196, '969.39', [38, 60, 95, 3, 0]), month: figures('171000.00', 180, '950.00', [44, 52, 80, 4, 0]),
    changes: [
      { key: 'sale', week: '5.3', month: '17.0' }, { key: 'DINE_IN', week: '5.3', month: '-9.1' }, { key: 'TAKEAWAY', week: '0.0', month: '15.4' },
      { key: 'DELIVERY', week: '1.1', month: '20.0' }, { key: 'MARKET_DELIVERY', week: '33.3', month: '0.0' }, { key: 'CAR_SERVICE', week: '0.0', month: '0.0' },
      { key: 'orders', week: '2.0', month: '11.1' }, { key: 'average', week: '3.2', month: '5.3' },
    ],
    month_to_date: {
      from: '2026-12-01', to: '2026-12-20', days: 20,
      by_type: [
        { order_type: 'DINE_IN', orders: 760, per_day: '38.0' }, { order_type: 'TAKEAWAY', orders: 1180, per_day: '59.0' }, { order_type: 'DELIVERY', orders: 1880, per_day: '94.0' },
        { order_type: 'MARKET_DELIVERY', orders: 80, per_day: '4.0' }, { order_type: 'CAR_SERVICE', orders: 0, per_day: '0.0' },
      ],
      orders: 3900, orders_per_day: '195.0', sale: '3840000.00', sale_per_day: '192000.00', average: '984.62',
    },
    last_year: null, server_time: '2026-12-20T21:42:00.000000Z', ...change,
  };
}
