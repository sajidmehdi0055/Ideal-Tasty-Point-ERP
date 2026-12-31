import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import type { ApprovalKind, ApprovalStatus, Cancellation, CancelStage, Discount, Spare } from '../domain/approval-types.js';
import { money } from '../domain/bill-math.js';
import type { OrderType } from '../domain/order-types.js';
import type { DayReport, SalesRow, StockLinks } from '../domain/report-types.js';
import { paisa } from '../domain/schemas.js';
import { readDiscountsAsAt, readRefunds, readSpares, rupees } from './pos5-sql.js';
import { CASH_OUT_SPLIT_SQL, REPORT_SQL, STOCK_LINKS_SQL, TAX_BY_RATE_SQL, type ReportStatement } from './report-sql.js';
import { readLocationNames } from '../../inventory/application/location-read-contract.js';
import { readWriteoffs } from './rider-writeoff.js';
import { ts } from './sql-time.js';

/**
 * The day-close report (docs/engineering/pos-5-contract.md 9; PKQ-11): the
 * 18 statements of 9.3 in one REPEATABLE READ READ ONLY transaction, as at the
 * day's close (else now), reshaped into DayReport. Names are read once per
 * kind (users, counters, riders, customers). Computed on demand; nothing stored.
 */
type Row = Record<string, unknown>;
export const m = (value: unknown): string => (value === null || value === undefined ? '0.00' : money(signed(String(value))));
export const n = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
const s = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
export function signed(value: string): bigint {
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  const p = BigInt(whole!) * 100n + BigInt((fraction + '00').slice(0, 2));
  return value.startsWith('-') ? -p : p;
}
const iso = (value: unknown): string | null => (value === null || value === undefined ? null
  : value instanceof Date ? value.toISOString().replace('Z', '000Z').replace(/\.(\d{3})000Z$/, '.$1000Z') : String(value));

export const dayNotFound = () => new AppError(404, 'BUSINESS_DAY_NOT_FOUND', 'Business day not found');

/** The report's day: the one asked, else the OPEN day ("so far"), else the newest closed. */
export async function reportDayId(db: Pick<PoolClient, 'query'>, auth: AuthContext, dayId: string | undefined): Promise<string> {
  const row = (await db.query<{ id: string }>({
    name: 'pos5-report-day',
    text: `SELECT id FROM pos_business_day WHERE branch_id = $1 AND ($2::uuid IS NULL OR id = $2)
           ORDER BY (status = 'OPEN') DESC, opened_at DESC, id DESC LIMIT 1`,
    values: [auth.branchId, dayId ?? null],
  })).rows[0];
  if (!row) throw dayNotFound();
  return row.id;
}

async function names(client: PoolClient, table: 'app_user' | 'pos_counter' | 'pos_rider' | 'pos_customer', ids: unknown[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
  if (unique.length === 0) return new Map();
  const column = table === 'app_user' ? 'display_name' : 'name';
  const rows = (await client.query<{ id: string; name: string }>({
    name: `pos5-report-names-${table}`, text: `SELECT id, ${column} AS name FROM ${table} WHERE id = ANY($1::uuid[])`, values: [unique],
  })).rows;
  return new Map(rows.map(r => [r.id, r.name]));
}

export const salesRow = (r: Row): SalesRow => ({
  orders: n(r.orders), orders_cancelled: n(r.orders_cancelled), orders_open: n(r.orders_open), gross_items: m(r.gross_items), cancelled: m(r.cancelled),
  discounts: m(r.discounts), delivery_charges: m(r.delivery_charges), tax: m(r.tax), sales_total: m(r.sales_total),
  with_rider_unpaid: m(r.with_rider_unpaid), due_unpaid: m(r.due_unpaid), written_off: m(r.written_off),
});

/** GET /api/pos/reports/day (9.1). */
export async function dayReport(pool: Pool, auth: AuthContext, dayIdAsked: string | undefined): Promise<DayReport> {
  return inTransaction(pool, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', async client => {
    const dayId = await reportDayId(client, auth, dayIdAsked);
    const results = {} as Record<ReportStatement, Row[]>;
    for (const name of Object.keys(REPORT_SQL) as ReportStatement[]) results[name] = await runReportStatement(client, name, dayId);
    const report = await assemble(client, auth, dayId, results);
    report.stock_links = await stockLinks(client, auth, dayId);
    await cashOutSplit(client, dayId, report);
    report.money.tax_by_rate = (await client.query<DayReport['money']['tax_by_rate'][number]>({ name: 'mahir113-report-tax', text: TAX_BY_RATE_SQL, values: [dayId] })).rows;
    return report;
  }, 'Read and rollback failed', true);
}

export interface CashOutSplitRow {
  shift_id: string; cash_out_expense: string; cash_out_handover: string; cash_out_other: string;
  expense_corrections: string; by_head: { head_id: string; head_name: string; count: number; net: string }[];
  by_receiver: { user_id: string; count: number; amount: string }[];
}
/** CASH_OUT_SPLIT_SQL of one day, one row per shift (the day report and the Mahir 8.1 sales reports). */
export async function readCashOutSplit(client: PoolClient, dayId: string): Promise<CashOutSplitRow[]> {
  return (await client.query<CashOutSplitRow>({ name: 'mahir110-report-cash-out-split', text: CASH_OUT_SPLIT_SQL, values: [dayId] })).rows;
}

/** One REPORT_SQL statement of one day (named, so the connection prepares it once). */
export async function runReportStatement(client: PoolClient, name: ReportStatement, dayId: string): Promise<Record<string, unknown>[]> {
  return (await client.query<Record<string, unknown>>({ name: `pos5-report-${name}`, text: REPORT_SQL[name], values: [dayId] })).rows;
}

/**
 * Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.4, D-12): each shift's cash out split into expense / handover / other
 * and its expense corrections; the day's expenses per head (net) and handovers per receiver; as at the report's t.at.
 */
async function cashOutSplit(client: PoolClient, dayId: string, report: DayReport): Promise<void> {
  const rows = await readCashOutSplit(client, dayId);
  const split = new Map(rows.map(r => [r.shift_id, r]));
  report.money.shifts = report.money.shifts.map(x => {
    const r = split.get(x.shift_id);
    return { ...x, cash_out_expense: m(r?.cash_out_expense), cash_out_handover: m(r?.cash_out_handover), cash_out_other: m(r?.cash_out_other),
      expense_corrections: m(r?.expense_corrections) };
  });
  const heads = new Map<string, DayReport['money']['expenses_by_head'][number]>();
  const receivers = new Map<string, { count: number; amount: bigint }>();
  for (const r of rows) {
    for (const h of r.by_head) {
      const row = heads.get(h.head_id) ?? { head_id: h.head_id, head_name: h.head_name, count: 0, net: '0.00' };
      row.count += h.count;
      row.net = money(paisa(row.net) + signed(h.net));
      heads.set(h.head_id, row);
    }
    for (const x of r.by_receiver) {
      const row = receivers.get(x.user_id) ?? { count: 0, amount: 0n };
      row.count += x.count;
      row.amount += signed(x.amount);
      receivers.set(x.user_id, row);
    }
  }
  const users = await names(client, 'app_user', [...receivers.keys()]);
  report.money.expenses_by_head = [...heads.values()].sort((a, b) => a.head_name.localeCompare(b.head_name) || a.head_id.localeCompare(b.head_id));
  report.money.handovers_by_receiver = [...receivers.entries()].map(([id, x]) => ({ user_id: id, name: users.get(id) ?? '', count: x.count, amount: money(x.amount) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.user_id.localeCompare(b.user_id));
}

/** 7.4: first links (no link before), link changes (incl. unlinking) and item department moves, oldest first; location names through Inventory's read contract. */
async function stockLinks(client: PoolClient, auth: AuthContext, dayId: string): Promise<StockLinks> {
  const rows = (await client.query<{ entity_type: string; entity_id: string; actor_id: string; occurred_at: Date; name: string | null;
    before_location_id: string | null; after_location_id: string | null; before_department_name: string | null; after_department_name: string | null }>({
    name: 'pos6-report-stock-links', text: STOCK_LINKS_SQL, values: [dayId, auth.branchId],
  })).rows;
  const locations = await readLocationNames(client, rows.filter(r => r.entity_type === 'DEPARTMENT')
    .flatMap(r => [r.before_location_id, r.after_location_id]).filter((id): id is string => id !== null), auth.branchId);
  const users = await names(client, 'app_user', rows.map(r => r.actor_id));
  const result: StockLinks = { first_links: [], link_changes: [], item_moves: [] };
  for (const r of rows) {
    const at = iso(r.occurred_at)!;
    const by = users.get(r.actor_id) ?? '';
    if (r.entity_type === 'ITEM') {
      result.item_moves.push({ menu_item_id: r.entity_id, item_name: r.name ?? '', from_department_name: r.before_department_name ?? '',
        to_department_name: r.after_department_name ?? '', at, by_name: by });
    } else if (r.before_location_id === null && r.after_location_id !== null) {
      result.first_links.push({ department_id: r.entity_id, department_name: r.name ?? '', location_id: r.after_location_id,
        location_name: locations.get(r.after_location_id) ?? '', at, by_name: by });
    } else {
      result.link_changes.push({ department_id: r.entity_id, department_name: r.name ?? '',
        from_location_name: r.before_location_id === null ? null : locations.get(r.before_location_id) ?? '',
        to_location_name: r.after_location_id === null ? null : locations.get(r.after_location_id) ?? '', at, by_name: by });
    }
  }
  return result;
}

async function assemble(client: PoolClient, auth: AuthContext, dayId: string, r: Record<ReportStatement, Row[]>): Promise<DayReport> {
  const head = (await client.query<{ id: string; business_date: string; status: 'OPEN' | 'CLOSED'; opened_at: string; closed_at: string | null;
    opened_by_name: string; closed_by_name: string | null; as_at: string; server_time: string; bill_tax: string; branch_id: string }>({
    name: 'pos5-report-head',
    text: `SELECT d.id, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, d.status, ${ts('d.opened_at')} AS opened_at, ${ts('d.closed_at')} AS closed_at,
                  ou.display_name AS opened_by_name, cu.display_name AS closed_by_name, ${ts('COALESCE(d.closed_at, clock_timestamp())')} AS as_at,
                  ${ts('clock_timestamp()')} AS server_time, d.branch_id,
                  (SELECT COALESCE(sum(b.tax_amount), 0)::numeric(14,2)::text FROM pos_bill b
                    WHERE b.business_day_id = d.id AND b.paid_at <= COALESCE(d.closed_at, clock_timestamp())) AS bill_tax
           FROM pos_business_day d JOIN app_user ou ON ou.id = d.opened_by LEFT JOIN app_user cu ON cu.id = d.closed_by WHERE d.id = $1`,
    values: [dayId],
  })).rows[0]!;
  const users = await names(client, 'app_user', [
    ...r.R1_sales.map(x => x.taken_by), ...r.R2_shifts.flatMap(x => [x.cashier_id, x.closed_by, x.reviewed_by]),
    ...r.R3_discounts.flatMap(x => [x.requested_by, x.approved_by, x.removed_by]), ...r.R3_cancellations.flatMap(x => [x.requested_by, x.approved_by]),
    ...r.R3_cancellation_lines.map(x => x.seen_by), ...r.R3_spares.map(x => x.closed_by), ...r.R3_charge_changes.map(x => x.changed_by),
    ...r.R3_approvals.flatMap(x => [x.requested_by, x.decided_by]),
  ]);
  const counters = await names(client, 'pos_counter', [...r.R1_sales.map(x => x.pos_counter_id), ...r.R2_shifts.map(x => x.pos_counter_id)]);
  const riders = await names(client, 'pos_rider', [...r.R2_debt_received.map(x => x.rider_id), ...r.R3_cancellations.map(x => x.rider_id)]);
  const user = (id: unknown) => (typeof id === 'string' ? users.get(id) ?? '' : null);

  /* 1. Sales. */
  const total = r.R1_sales.find(x => x.pos_counter_id === null && x.taken_by === null && x.order_type === null);
  const refundsToday = r.R3_refunds.reduce((sum, x) => sum + signed(String(x.amount)), 0n);
  const salesTotal = total ? salesRow(total) : salesRow({});
  const sales: DayReport['sales'] = {
    total: salesTotal,
    by_counter: r.R1_sales.filter(x => x.pos_counter_id !== null).map(x => ({ ...salesRow(x), counter_id: String(x.pos_counter_id), counter_name: counters.get(String(x.pos_counter_id)) ?? '' })),
    by_cashier: r.R1_sales.filter(x => x.taken_by !== null).map(x => ({ ...salesRow(x), user_id: String(x.taken_by), name: users.get(String(x.taken_by)) ?? '' })),
    by_order_type: r.R1_sales.filter(x => x.order_type !== null).map(x => ({ ...salesRow(x), order_type: x.order_type as OrderType })),
    refunds_today: money(refundsToday), sales_less_refunds: money(paisa(salesTotal.sales_total) - refundsToday),
  };

  /* 2. Money. */
  const methods = (await client.query<{ id: string; name: string; kind: string }>({
    name: 'pos5-report-methods', text: 'SELECT id, name, kind FROM pos_payment_method WHERE branch_id = $1', values: [head.branch_id],
  })).rows;
  const methodId = (kind: unknown, name: unknown) => methods.find(x => x.kind === kind && x.name === name)?.id ?? '';
  const byMethod = new Map<string, DayReport['money']['by_method'][number]>();
  for (const x of r.R2_methods) {
    byMethod.set(`${x.method_kind}:${x.method_name}`, {
      method_id: String(x.method_id), method_name: String(x.method_name), kind: x.method_kind as 'CASH', received: m(x.amount), refunded: '0.00',
      net: m(x.amount), parts: n(x.parts), from_riders: m(x.from_riders),
    });
  }
  for (const x of r.R2_refunds) {
    const key = `${x.method_kind}:${x.method_name}`;
    const row = byMethod.get(key) ?? {
      method_id: methodId(x.method_kind, x.method_name), method_name: String(x.method_name), kind: x.method_kind as 'CASH', received: '0.00', refunded: '0.00',
      net: '0.00', parts: 0, from_riders: '0.00',
    };
    row.refunded = money(paisa(row.refunded) + signed(String(x.amount)));
    row.net = money(paisa(row.received) - paisa(row.refunded));
    byMethod.set(key, row);
  }
  const refundedAsCash = new Map<string, { method_name: string; kind: 'CARD' | 'ONLINE' | 'BANK'; amount: string; count: number }>();
  for (const x of r.R2_refunds.filter(x => x.non_cash_refunded_as_cash === true)) {
    const key = `${x.method_kind}:${x.method_name}`;
    const row = refundedAsCash.get(key) ?? { method_name: String(x.method_name), kind: x.method_kind as 'CARD' | 'ONLINE' | 'BANK', amount: '0.00', count: 0 };
    row.amount = money(paisa(row.amount) + signed(String(x.amount)));
    row.count += n(x.parts);
    refundedAsCash.set(key, row);
  }
  const refundTax = r.R3_refunds.reduce((sum, x) => sum + signed(String(x.tax_amount)), 0n);
  const shifts = r.R2_shifts.map(x => {
    const expected = x.expected_cash !== null ? m(x.expected_cash) : m(x.account);
    return {
      shift_id: String(x.id), counter_name: counters.get(String(x.pos_counter_id)) ?? '', cashier_name: user(x.cashier_id) ?? '',
      status: x.status as 'OPEN' | 'CLOSED', opening_float: m(x.opening_float), cash_sales: m(x.cash_sales), cash_collections: m(x.cash_collections),
      cash_in: m(x.cash_in), cash_out: m(x.cash_out), rider_change_out: m(x.rider_change_out), rider_change_back: m(x.rider_change_back),
      rider_debt_received: m(x.rider_debt_received), cash_refunds: m(x.cash_refunds), expected_cash: expected,
      counted_cash: x.counted_cash === null ? null : m(x.counted_cash), difference: x.cash_difference === null ? null : m(x.cash_difference),
      close_note: s(x.close_note), closed_by_name: user(x.closed_by), reviewed_by_name: user(x.reviewed_by), reviewed_at: iso(x.reviewed_at),
      review_note: s(x.review_note),
      // Mahir 1.10: filled by cashOutSplit in the same transaction.
      cash_out_expense: '0.00', cash_out_handover: '0.00', cash_out_other: '0.00', expense_corrections: '0.00',
    };
  });
  const counted = shifts.every(x => x.counted_cash !== null);
  const moneySection: DayReport['money'] = {
    by_method: [...byMethod.values()].sort((a, b) => a.method_name.localeCompare(b.method_name)),
    refunded_as_cash: [...refundedAsCash.values()],
    rider_debt_received: r.R2_debt_received.map(x => ({ rider_id: String(x.rider_id), name: riders.get(String(x.rider_id)) ?? '', amount: m(x.amount), count: n(x.payments) })),
    collections: r.R2_collections.map(x => ({ method_name: String(x.method_name), kind: String(x.method_kind), amount: m(x.amount), count: n(x.collections) })),
    tax_collected: money(paisa(head.bill_tax) - refundTax),
    // Mahir 11.3, 1.10: filled by their own statements in the same transaction.
    tax_by_rate: [], shifts, expenses_by_head: [], handovers_by_receiver: [],
    cash_total: {
      expected: money(shifts.reduce((sum, x) => sum + signed(x.expected_cash), 0n)),
      counted: counted && shifts.length > 0 ? money(shifts.reduce((sum, x) => sum + signed(x.counted_cash!), 0n)) : null,
      difference: counted && shifts.length > 0 ? money(shifts.reduce((sum, x) => sum + signed(x.difference ?? '0.00'), 0n)) : null,
    },
  };

  /* 3. Actions. */
  // Mahir 1.11 Amendment 1: a BLACKLIST request has no order (order_id NULL).
  const orderIds = [...new Set([...r.R3_discounts, ...r.R3_cancellations, ...r.R3_charge_changes, ...r.R3_approvals]
    .filter(x => x.order_id !== null).map(x => String(x.order_id)))];
  const orders = new Map((await client.query<{ id: string; order_number: number; token_no: number | null; area_name: string | null }>({
    name: 'pos5-report-orders',
    text: `SELECT o.id, o.order_number::int AS order_number, o.token_no, a.name AS area_name FROM pos_order o LEFT JOIN pos_delivery_area a ON a.id = o.delivery_area_id
           WHERE o.id = ANY($1::uuid[])`,
    values: [orderIds],
  })).rows.map(o => [o.id, o]));
  // What each discount counts, as at the day's close like every statement (POS-5 9.2, 9.3): the formula of pos5-sql.ts
  // discountSelect, changed together with the database function pos_order_discount_total (migration 202612310700).
  const discountsAsAt = new Map<string, Discount>();
  for (const orderId of new Set(r.R3_discounts.map(x => String(x.order_id)))) for (const d of await readDiscountsAsAt(client, orderId, dayId)) discountsAsAt.set(d.id, d);
  const requestNumbers = new Map((await client.query<{ id: string; n: number; note: string | null; decided_at: string | null }>({
    name: 'pos5-report-request-numbers',
    text: `SELECT id, request_number::int AS n, decision_note AS note, decided_at::text AS decided_at FROM pos_approval_request WHERE id = ANY($1::uuid[])`,
    values: [[...r.R3_discounts, ...r.R3_cancellations, ...r.R3_approvals].map(x => x.approval_request_id ?? x.id).filter(Boolean)],
  })).rows.map(x => [x.id, x]));
  const printed = (x: Row) => (x.unpaid_bill_printed_at ? { printed_at: iso(x.unpaid_bill_printed_at)!, total: m(x.unpaid_bill_printed_total) } : null);
  const discounts = r.R3_discounts.map(x => {
    const asAt = discountsAsAt.get(String(x.id));
    const status = x.status as 'ACTIVE' | 'REMOVED';
    return {
      id: String(x.id), line_id: s(x.line_id), line_label: asAt?.line_label ?? null, kind: x.discount_kind as 'AMOUNT' | 'PERCENT', value: m(x.value),
      base_amount: m(x.base_amount), amount: m(x.amount), counted_amount: status === 'REMOVED' ? '0.00' : asAt?.counted_amount ?? m(x.amount),
      reason: String(x.reason), requested_by_name: user(x.requested_by) ?? '', approved_by_name: user(x.approved_by),
      approval_request_number: x.approval_request_id ? requestNumbers.get(String(x.approval_request_id))?.n ?? null : null, status,
      removed_by_name: user(x.removed_by), removed_at: status === 'REMOVED' ? asAt?.removed_at ?? null : null, remove_reason: s(x.remove_reason),
      created_at: iso(x.created_at)!, order_number: n(x.order_number), token_no: orders.get(String(x.order_id))?.token_no ?? null, unpaid_bill_printed: printed(x),
    };
  });
  const refundNumbers = new Map(r.R3_refunds.map(x => [String(x.id), n(x.refund_number)]));
  const otherRefundIds = r.R3_cancellations.map(x => s(x.refund_id)).filter((id): id is string => id !== null && !refundNumbers.has(id));
  for (const refund of await readRefunds(client, otherRefundIds)) refundNumbers.set(refund.id, refund.refund_number);
  const lineMap = new Map<string, Cancellation['lines']>();
  for (const x of r.R3_cancellation_lines) {
    const list = lineMap.get(String(x.cancellation_id)) ?? [];
    list.push({
      line_id: String(x.line_id), line_no: n(x.line_no), kind: x.line_kind as 'ITEM', label: `${n(x.quantity)} × ${x.item_name}${x.size_name ? ` ${x.size_name}` : ''}`,
      quantity: n(x.quantity), amount: m(x.amount), stage: x.stage as CancelStage, needs_seen: x.needs_seen === true, seen_by_name: user(x.seen_by),
      seen_at: iso(x.seen_at), spare_id: s(x.spare_id),
    });
    lineMap.set(String(x.cancellation_id), list);
  }
  const cancellations = r.R3_cancellations.map(x => ({
    id: String(x.id), scope: x.scope as 'LINES' | 'ORDER', reason: String(x.reason), amount: m(x.amount), kept_as_spare: n(x.kept_as_spare),
    requested_by_name: user(x.requested_by) ?? '', approved_by_name: user(x.approved_by),
    approval_request_number: x.approval_request_id ? requestNumbers.get(String(x.approval_request_id))?.n ?? null : null,
    refund_number: x.refund_id ? refundNumbers.get(String(x.refund_id)) ?? null : null, created_at: iso(x.created_at)!,
    lines: lineMap.get(String(x.id)) ?? [], order_number: n(x.order_number), token_no: orders.get(String(x.order_id))?.token_no ?? null,
    unpaid_bill_printed: printed(x),
    with_rider: x.rider_id ? { rider_id: String(x.rider_id), rider_name: riders.get(String(x.rider_id)) ?? '', amount_due: m(x.amount_due) } : null,
  }));
  const chargeChanges = r.R3_charge_changes.map(x => ({
    order_number: n(x.order_number), area_name: orders.get(String(x.order_id))?.area_name ?? '', old_charge: m(x.old_charge), new_charge: m(x.new_charge),
    reason: String(x.reason), changed_by_name: user(x.changed_by) ?? '', changed_at: iso(x.changed_at)!, unpaid_bill_printed: printed(x),
  }));
  const cancellationById = new Map(cancellations.map(c => [c.id, c]));
  const refunds = (await readRefunds(client, r.R3_refunds.map(x => String(x.id)))).map(refund => {
    const asAt = refund.cancellation ? cancellationById.get(refund.cancellation.id) : undefined;
    const viewed = hasPermission(auth, 'customer.view') ? refund : { ...refund, parts: refund.parts.map(({ customer: _c, ...part }) => { void _c; return part; }) };
    return asAt ? { ...viewed, cancellation: asAt } : viewed;
  });
  const sparesNow = new Map((await readSpares(client, r.R3_spares.map(x => String(x.id)))).map(sp => [sp.id, sp]));
  let unusedSpares = 0n;
  const spares: Spare[] = r.R3_spares.map(x => {
    unusedSpares += signed(String(x.wasted_value ?? '0'));
    const now = sparesNow.get(String(x.id))!;
    const closed = x.status !== 'OPEN';
    return { ...now, status: x.status as Spare['status'], used: n(x.used), closed_by_name: closed ? now.closed_by_name : null,
      closed_at: closed ? now.closed_at : null, close_reason: s(x.close_reason) };
  });
  const writeoffs = await readWriteoffs(client, r.R3_writeoffs.map(x => String(x.id)));
  const approvals = r.R3_approvals.map(x => ({
    request_number: n(x.request_number), kind: x.kind as ApprovalKind,
    order_number: x.order_id === null ? null : orders.get(String(x.order_id))?.order_number ?? 0, amount: m(x.amount),
    reason: String(x.reason), status: x.status as ApprovalStatus, requested_by_name: user(x.requested_by) ?? '', decided_by_name: user(x.decided_by),
    created_at: iso(x.created_at)!, decided_at: iso(x.decided_at),
    decision_note: x.decided_at ? requestNumbers.get(String(x.id))?.note ?? null : null,
  }));
  const decreases = chargeChanges.filter(c => paisa(c.new_charge) < paisa(c.old_charge));
  const actions: DayReport['actions'] = {
    discounts, cancellations, delivery_charge_changes: chargeChanges, refunds, spares, rider_writeoffs: writeoffs, approvals,
    totals: {
      discounts: money(discounts.reduce((sum, d) => sum + paisa(d.counted_amount), 0n)),
      discounts_after_unpaid_print: discounts.filter(d => d.unpaid_bill_printed !== null).length,
      cancellations_after_unpaid_print: cancellations.filter(c => c.unpaid_bill_printed !== null).length,
      charge_reductions_after_unpaid_print: decreases.filter(c => c.unpaid_bill_printed !== null).length,
      cancelled_before_payment: money(r.R3_cancellations.filter(x => x.refund_id === null).reduce((sum, x) => sum + signed(String(x.amount)), 0n)),
      unused_spares: money(unusedSpares), refunds: money(refundsToday),
      refunded_as_cash: money([...refundedAsCash.values()].reduce((sum, x) => sum + paisa(x.amount), 0n)),
      charge_reductions: money(decreases.reduce((sum, c) => sum + paisa(c.old_charge) - paisa(c.new_charge), 0n)),
      written_off: money(writeoffs.reduce((sum, w) => sum + paisa(w.total), 0n)),
    },
  };

  /* 4. Items and outstanding. */
  const items: DayReport['items'] = {
    lines: r.R4_items.map(x => ({
      menu_item_id: String(x.menu_item_id), menu_item_size_id: String(x.menu_item_size_id), kind: x.line_kind as 'ITEM', item_name: String(x.item_name),
      size_name: String(x.size_name), sold: n(x.sold), cancelled: n(x.cancelled), net_quantity: n(x.net_quantity),
      net_value: x.line_kind === 'DEAL_PART' ? '0.00' : m(x.net_value),
    })),
  };
  const riderRows = r.R4_riders.filter(x => n(x.orders_out) > 0 || signed(String(x.change_out)) !== 0n || signed(String(x.debt)) !== 0n).map(x => ({
    rider_id: String(x.id), name: String(x.name), orders_out: n(x.orders_out), orders_due: m(x.orders_due), change_out: m(x.change_out),
    total: money(signed(String(x.orders_due)) + signed(String(x.change_out))), debt: m(x.debt),
  }));
  const credit = r.R4_credit[0] ?? {};
  const seesCustomers = hasPermission(auth, 'customer.view');
  const customers = seesCustomers ? await names(client, 'pos_customer', r.R4_credit_today.map(x => x.customer_id)) : new Map<string, string>();
  const today = new Map<string, { customer_id: string; name: string; charged: string; collected: string; reversed: string }>();
  if (seesCustomers) {
    for (const x of r.R4_credit_today) {
      const id = String(x.customer_id);
      const row = today.get(id) ?? { customer_id: id, name: customers.get(id) ?? '', charged: '0.00', collected: '0.00', reversed: '0.00' };
      const amount = signed(String(x.amount));
      if (x.kind === 'CHARGE') row.charged = money(amount);
      else if (x.kind === 'COLLECTION') row.collected = money(-amount);
      else row.reversed = money(-amount);
      today.set(id, row);
    }
  }
  return {
    day: {
      id: head.id, business_date: head.business_date, status: head.status, opened_at: head.opened_at, closed_at: head.closed_at,
      opened_by_name: head.opened_by_name, closed_by_name: head.closed_by_name, as_at: head.as_at,
    },
    sales, money: moneySection, actions, items, stock_links: { first_links: [], link_changes: [], item_moves: [] },
    outstanding: {
      riders: riderRows, riders_total: money(riderRows.reduce((sum, x) => sum + paisa(x.total), 0n)),
      credit: {
        customers_owing: n(credit.customers_owing), outstanding: m(credit.outstanding), customers_advance: n(credit.customers_advance), advance: m(credit.advance),
        today: [...today.values()],
      },
    },
    server_time: head.server_time,
  };
}

export { rupees };
