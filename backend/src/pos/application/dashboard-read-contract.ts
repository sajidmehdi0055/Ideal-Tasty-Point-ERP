import type { PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import type { Run } from '../../platform/db/pg-lanes.js';
import { APPROVAL_KINDS, APPROVE_CODE, type ApprovalKind } from '../domain/approval-types.js';
import type { OrderType } from '../domain/order-types.js';
import {
  addDays, addMoney, average, averageOf, CASH_IN_PARTS, CASH_OUT_PARTS, change, monthBefore, monthToDate, rupees, share, subtractMoney, whole,
} from '../domain/sales-report.js';
import {
  countDayCancellations, countPendingCredit, latestClosedDate, readClock, readCreditNow, readDaysOfDates, readHourlySales, readOpenBusinessDay, readOpenOrderCounts,
  type DashboardDay, type HourRow,
} from '../persistence/dashboard-store.js';
import { countDecidable } from '../persistence/pg-pos-order-repository.js';
import { m, n, runReportStatement } from '../persistence/report-store.js';
import { listRiderRows } from '../persistence/rider-sql.js';
import { zSalesOfDays } from '../persistence/sales-report-store.js';
import { openShiftsOfDay, readFigures } from '../persistence/shift-sql.js';

/**
 * DASH-1 (docs/engineering/dash-1-contract.md 3 to 5): what the dashboard reads of POS. Every function takes the
 * caller's client (a REPEATABLE READ READ ONLY transaction of the composer; `readSales` takes its `run`, so that its
 * independent parts may run side by side) and the AuthContext; the branch always comes from it. Read only. Who may see which part is the composer's decision.
 */
type Money = string;

export type DashboardPaymentKind = 'CASH' | 'CARD' | 'BANK' | 'CREDIT' | 'WITH_RIDER' | 'WRITTEN_OFF' | 'CANCELLED_LATER' | 'EARLIER_ORDERS' | 'TAX_DIFFERENCE';

export interface PosToday {
  server_time: string;
  /** The open day's business date, else today's calendar date (Asia/Karachi). */
  business_date: string;
  open: DashboardDay | null;
  /** Every business day of the open day's date; none without an open day. */
  days: DashboardDay[];
}

export async function readPosToday(client: PoolClient, auth: AuthContext): Promise<PosToday> {
  const clock = await readClock(client);
  const open = await readOpenBusinessDay(client, auth.branchId);
  return {
    server_time: clock.server_time, business_date: open?.business_date ?? clock.calendar_date, open,
    days: open ? await readDaysOfDates(client, auth.branchId, [open.business_date]) : [],
  };
}

export interface DayTotals { total: Money; orders: number }
const totalsOf = (rows: readonly HourRow[]): DayTotals => ({
  total: addMoney(rows.map(x => m(x.sales_total))), orders: rows.reduce((sum, x) => sum + n(x.orders), 0),
});
const changes = (now: DayTotals, before: DayTotals | null) => {
  const comparable = before !== null && rupees(before.total).top !== 0n;
  return {
    total: comparable ? change(rupees(now.total), rupees(before.total)) : null,
    orders: comparable ? change(whole(now.orders), whole(before.orders)) : null,
    average: comparable ? change(averageOf(now.total, now.orders), averageOf(before.total, before.orders)) : null,
  };
};

/** Full figures of CLOSED days (as at their close; they do not change). Memory only, keyed by day id. */
export class ClosedDayCache {
  private readonly days = new Map<string, DayTotals>();
  get(id: string): DayTotals | undefined { return this.days.get(id); }
  set(id: string, value: DayTotals): void { this.days.set(id, value); }
}

/** The hour bars: today's days against the comparison days, matched by hours since the midnight of their business date. */
function hourBars(rows: readonly HourRow[], todayIds: ReadonlySet<string>, hasPrevious: boolean) {
  const sold = rows.filter(x => x.hour_no !== null && rupees(m(x.sales_total)).top !== 0n);
  if (sold.length === 0) return [];
  const numbers = sold.map(x => x.hour_no!);
  const [first, last] = [Math.min(...numbers), Math.max(...numbers)];
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const at = sold.filter(x => x.hour_no === first + index);
    return {
      hour: (((first + index) % 24) + 24) % 24,
      amount: addMoney(at.filter(x => todayIds.has(x.day_id)).map(x => m(x.sales_total))),
      previous: hasPrevious ? addMoney(at.filter(x => !todayIds.has(x.day_id)).map(x => m(x.sales_total))) : null,
    };
  });
}

function paymentRows(payments: Awaited<ReturnType<typeof zSalesOfDays>>['payments'], sale: Money) {
  const of = (match: (x: (typeof payments)[number]) => boolean) => addMoney(payments.filter(match).map(x => x.amount));
  const method = (...kinds: string[]) => of(x => x.kind === 'METHOD' && kinds.includes(x.method_kind!));
  const rows: { kind: DashboardPaymentKind; amount: Money }[] = [
    { kind: 'CASH', amount: method('CASH') }, { kind: 'CARD', amount: method('CARD') }, { kind: 'BANK', amount: method('ONLINE', 'BANK') },
    { kind: 'CREDIT', amount: method('CREDIT') }, { kind: 'WITH_RIDER', amount: of(x => x.kind === 'WITH_RIDER') },
  ];
  for (const kind of ['WRITTEN_OFF', 'CANCELLED_LATER', 'EARLIER_ORDERS', 'TAX_DIFFERENCE'] as const) {
    const amount = of(x => x.kind === kind);
    if (rupees(amount).top !== 0n) rows.push({ kind, amount });
  }
  return rows.map(x => ({ ...x, share: share(x.amount, sale) }));
}

/** The day report's items (R4_items) of the days: item and size, deal parts out, net quantity above 0, its order. */
async function topItems(client: PoolClient, days: readonly DashboardDay[]) {
  interface Item { name: string; size_name: string; quantity: number; amount: Money; order: string }
  const items = new Map<string, Item>();
  for (const day of days) {
    for (const x of await runReportStatement(client, 'R4_items', day.id)) {
      if (x.line_kind === 'DEAL_PART') continue;
      const key = `${x.menu_item_size_id}:${x.line_kind}`;
      const found = items.get(`${x.menu_item_id}:${key}`);
      items.set(`${x.menu_item_id}:${key}`, {
        name: String(x.item_name), size_name: x.size_name === null ? '' : String(x.size_name), order: key,
        quantity: (found?.quantity ?? 0) + n(x.net_quantity), amount: addMoney([found?.amount ?? '0.00', m(x.net_value)]),
      });
    }
  }
  const value = (x: Item) => rupees(x.amount).top;
  return [...items.values()].filter(x => x.quantity > 0)
    .sort((a, b) => (value(a) === value(b) ? (a.order < b.order ? -1 : 1) : value(a) > value(b) ? -1 : 1))
    .slice(0, 10).map(({ order: _order, ...x }) => { void _order; return x; });
}

/** How many times: the day report's rows — discounts in force, cancellations that are not a refund's (counted apart), refunds. */
async function actionCounts(client: PoolClient, days: readonly DashboardDay[]) {
  const counts = { discounts: 0, cancellations: 0, refunds: 0 };
  for (const day of days) {
    counts.discounts += (await runReportStatement(client, 'R3_discounts', day.id)).filter(x => x.status === 'ACTIVE').length;
    counts.cancellations += await countDayCancellations(client, day.id);
    counts.refunds += (await runReportStatement(client, 'R3_refunds', day.id)).length;
  }
  return counts;
}

async function credit(client: PoolClient, auth: AuthContext, days: readonly DashboardDay[]) {
  const given: Money[] = [];
  const received: Money[] = [];
  for (const day of days) {
    for (const x of await runReportStatement(client, 'R4_credit_today', day.id)) {
      if (x.kind === 'CHARGE') given.push(m(x.amount));
      if (x.kind === 'COLLECTION') received.push(m(x.amount));
    }
  }
  // Shown as money moved, without the ledger's sign.
  const unsigned = (value: Money) => value.replace(/^-/, '');
  return {
    outstanding: m(await readCreditNow(client, auth.branchId)),
    given_today: unsigned(addMoney(given)), received_today: unsigned(addMoney(received)),
  };
}

async function previousDay(client: PoolClient, auth: AuthContext) {
  const date = await latestClosedDate(client, auth.branchId);
  if (date === null) return null;
  const days = await readDaysOfDates(client, auth.branchId, [date]);
  const z = await zSalesOfDays(client, auth.branchId, days);
  const differences: Money[] = [];
  let shifts = 0;
  for (const day of days) {
    for (const x of await runReportStatement(client, 'R2_shifts', day.id)) {
      shifts += 1;
      differences.push(m(x.cash_difference));
    }
  }
  return {
    business_date: date, total: z.total.sale, orders: z.total.orders, average: average(z.total.sale, z.total.orders),
    cash_difference: shifts === 0 ? null : addMoney(differences),
  };
}

/** The bars' days and figures: today's days and the business days of the same date a week before. */
async function comparisonHours(client: PoolClient, auth: AuthContext, today: PosToday) {
  const { days } = today;
  // PKQ-282: the business days of the same date a week before, as at the same time a week ago.
  const before = today.open ? await readDaysOfDates(client, auth.branchId, [addDays(today.business_date, -7)]) : [];
  const rows = await readHourlySales(client, auth.branchId, [
    ...days.map(x => ({ id: x.id, back: null })), ...before.map(x => ({ id: x.id, back: 7 })),
  ]);
  return { rows, compared: before.length > 0 };
}

/** `dashboard.view` + `pos.report.view`: the sale, its comparison and hours, the Z-report's tables and the credit card. */
export async function readSales(run: Run, auth: AuthContext, today: PosToday) {
  const { days } = today;
  const [z, counts, { rows, compared }, creditCard, items, dayBefore] = await Promise.all([
    run(client => zSalesOfDays(client, auth.branchId, days)),
    run(client => actionCounts(client, days)),
    run(client => comparisonHours(client, auth, today)),
    run(client => credit(client, auth, days)),
    run(client => topItems(client, days)),
    today.open ? Promise.resolve(undefined) : run(client => previousDay(client, auth)),
  ]);
  const todayIds = new Set(days.map(x => x.id));
  const previous = compared ? totalsOf(rows.filter(x => !todayIds.has(x.day_id))) : null;
  const now = { total: z.total.sale, orders: z.total.orders };
  return {
    ...now, average: average(now.total, now.orders),
    previous: previous ? { ...previous, average: average(previous.total, previous.orders) } : null,
    change: changes(now, previous),
    discounts: { count: counts.discounts, amount: z.total.discounts },
    cancellations: { count: counts.cancellations, amount: z.total.cancelled },
    refunds: { count: counts.refunds, amount: z.refunds },
    hours: today.open ? hourBars(rows, todayIds, previous !== null) : [],
    by_order_type: z.by_order_type.map(x => ({ order_type: x.order_type as OrderType, orders: x.orders, amount: x.sale, share: share(x.sale, now.total) })),
    payments: paymentRows(z.payments, now.total),
    not_paid: { count: z.notPaid?.orders ?? 0, amount: z.notPaid?.amount ?? '0.00' },
    top_items: items,
    credit: creditCard,
    ...(today.open ? {} : { previous_day: dayBefore ?? null }),
  };
}
export const readOrdersOpen = (client: PoolClient, auth: AuthContext, today: PosToday) =>
  readOpenOrderCounts(client, auth.branchId, today.open?.id ?? null);

const DRAWER_KEYS = ['sales', 'opening', 'cash_in', 'cash_out', 'expected'] as const;

/** Open shifts only, the shift view's figures. Cash aaya / gaya = the Registers' parts without the opening. */
export async function readDrawers(client: PoolClient, auth: AuthContext, today: PosToday) {
  const open = today.open ? await openShiftsOfDay(client, today.open.id) : [];
  const shifts: ({ shift_id: string; counter_name: string; cashier_name: string } & Record<(typeof DRAWER_KEYS)[number], Money>)[] = [];
  const collections: Money[] = [];
  for (const shift of open) {
    const f = await readFigures(client, auth.branchId, shift.id);
    const corrections = m(f.expense_corrections);
    const parts = {
      opening: f.opening_float, cash_sales: f.cash_sales, collections: f.cash_collections, other_in: subtractMoney(f.cash_in, corrections),
      rider_change_back: f.rider_change_back, rider_debt: f.rider_debt_received, refunds: f.cash_refunds,
      expenses: subtractMoney(f.cash_out_expense, corrections), handover: f.cash_out_handover, other_out: f.cash_out_other,
      rider_change_out: f.rider_change_out, expected: f.expected_cash,
    };
    collections.push(parts.collections);
    shifts.push({
      shift_id: shift.id, counter_name: shift.counter_name, cashier_name: shift.cashier_name, sales: f.sales_total, opening: parts.opening,
      cash_in: addMoney(CASH_IN_PARTS.filter(key => key !== 'opening').map(key => parts[key])),
      cash_out: addMoney(CASH_OUT_PARTS.map(key => parts[key])), expected: parts.expected,
    });
  }
  const differences: Money[] = [];
  for (const day of today.days) {
    for (const x of await runReportStatement(client, 'R2_shifts', day.id)) if (x.status === 'CLOSED') differences.push(m(x.cash_difference));
  }
  return {
    shifts,
    totals: Object.fromEntries(DRAWER_KEYS.map(key => [key, addMoney(shifts.map(x => x[key]))])) as Record<(typeof DRAWER_KEYS)[number], Money>,
    collections: addMoney(collections),
    closed_today: { count: differences.length, difference: addMoney(differences) },
  };
}

/** The Riders page's rows, inactive ones too (their debt counts). */
export async function readRiders(client: PoolClient, auth: AuthContext) {
  const rows = await listRiderRows(client, auth.branchId, 'ALL');
  const totalOut = addMoney(rows.map(x => x.outstanding));
  const totalDebt = addMoney(rows.map(x => x.debt));
  return {
    out: rows.filter(x => x.out_orders > 0 || rupees(x.change_out).top > 0n)
      // Earliest due first (the late ones), riders with change only last.
      .sort((a, b) => (a.next_due_at ?? '￿').localeCompare(b.next_due_at ?? '￿'))
      .map(x => ({
        rider_id: x.id, name: x.name, out_orders: x.out_orders, outstanding: x.outstanding, oldest_handed_at: x.oldest_handed_at,
        next_due_at: x.next_due_at,
      })),
    total_out: totalOut, total_debt: totalDebt, total: addMoney([totalOut, totalDebt]),
  };
}

/** The POS approval chips: the types the caller may decide, those with a count above 0; null when none may be decided. */
export async function readPosApprovals(client: PoolClient, auth: AuthContext) {
  const chips: { type: ApprovalKind | 'CREDIT'; count: number }[] = [];
  const kinds = APPROVAL_KINDS.filter(kind => hasPermission(auth, APPROVE_CODE[kind]));
  const credit = hasPermission(auth, 'pos.credit.approve');
  if (kinds.length === 0 && !credit) return null;
  for (const kind of kinds) chips.push({ type: kind, count: await countDecidable(client, auth, kind) });
  if (credit) chips.push({ type: 'CREDIT', count: await countPendingCredit(client, auth.branchId) });
  return chips.filter(x => x.count > 0);
}

export interface TrendPoint { date: string; previous_date: string | null; amount: Money | null; previous: Money | null }

/** Week (from Monday) or month (from the 1st) to today against the same days before; no business day = no bar. */
export async function readTrendPoints(client: PoolClient, auth: AuthContext, period: 'week' | 'month', cache: ClosedDayCache) {
  const today = await readPosToday(client, auth);
  const date = today.business_date;
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const dates = period === 'week' ? Array.from({ length: weekday + 1 }, (_, i) => addDays(date, i - weekday)) : monthToDate(date);
  const pairs = dates.map(x => ({ date: x, previous_date: period === 'week' ? addDays(x, -7) : monthBefore(x) }));
  const all = await readDaysOfDates(client, auth.branchId, [...new Set(pairs.flatMap(x => (x.previous_date ? [x.date, x.previous_date] : [x.date])))]);
  // Today's partner is cut at the same time of day.
  const partner = pairs[pairs.length - 1]!.previous_date;
  const back = partner ? Math.round((Date.parse(date) - Date.parse(partner)) / 86_400_000) : null;
  const now = Date.parse(today.server_time);
  const figures = new Map<string, DayTotals>();
  const toRead: { id: string; back: number | null }[] = [];
  const cacheable = new Set<string>();
  for (const day of all) {
    const cut = day.business_date === partner ? back : null;
    const full = day.status === 'CLOSED' && (cut === null || Date.parse(day.closed_at!) <= now - cut * 86_400_000);
    const cached = full ? cache.get(day.id) : undefined;
    if (cached) figures.set(day.id, cached);
    else {
      toRead.push({ id: day.id, back: cut });
      if (full) cacheable.add(day.id);
    }
  }
  const rows = await readHourlySales(client, auth.branchId, toRead);
  for (const { id } of toRead) {
    const totals = totalsOf(rows.filter(x => x.day_id === id));
    figures.set(id, totals);
    if (cacheable.has(id)) cache.set(id, totals);
  }
  const of = (businessDate: string | null): Money | null => {
    const found = all.filter(x => x.business_date === businessDate);
    return found.length === 0 ? null : addMoney(found.map(x => figures.get(x.id)!.total));
  };
  const points: TrendPoint[] = pairs.map(x => ({ ...x, amount: of(x.date), previous: of(x.previous_date) }));
  const total = addMoney(points.map(x => x.amount ?? '0.00'));
  const previousTotal = addMoney(points.map(x => x.previous ?? '0.00'));
  return {
    server_time: today.server_time, period, points, total, previous_total: previousTotal,
    change: rupees(previousTotal).top === 0n ? null : change(rupees(total), rupees(previousTotal)),
  };
}
