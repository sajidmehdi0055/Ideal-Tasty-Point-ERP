import type { PoolClient } from 'pg';
import { money } from '../domain/bill-math.js';
import { withLabel } from '../domain/bill-tax.js';
import type { TaxSetting } from '../domain/pay-types.js';
import type {
  ChangeOut, DeliveryArea, RiderHandover, RiderHandoverBrief, RiderOutstanding, RiderReceipt, RiderRow, RidersOut, RiderSlip,
} from '../domain/rider-types.js';
import { paisa } from '../domain/schemas.js';
import { ts } from './sql-time.js';

/**
 * POS-4 read statements (docs/engineering/pos-4-contract.md 6.2, 6.8): rider
 * rows with what each owes (derived, never stored: 5.3), hand-overs, slips,
 * receipts, what is out with riders (day close, 6.10). Every hot read touches
 * only OUT rows (partial indexes, 2.5).
 */
type Db = Pick<PoolClient, 'query'>;

export const AREA_COLUMNS = `id, name, name_ur, delivery_charge::text AS delivery_charge, return_minutes, sort_order, active`;

export async function readArea(db: Db, branchId: string, id: string): Promise<DeliveryArea | null> {
  return (await db.query<DeliveryArea>({
    name: 'pos4-area', text: `SELECT ${AREA_COLUMNS} FROM pos_delivery_area WHERE id = $1 AND branch_id = $2`, values: [id, branchId],
  })).rows[0] ?? null;
}

export async function listAreas(db: Db, branchId: string, active: boolean | undefined): Promise<DeliveryArea[]> {
  return (await db.query<DeliveryArea>({
    name: 'pos4-areas',
    text: `SELECT ${AREA_COLUMNS} FROM pos_delivery_area WHERE branch_id = $1 AND ($2::boolean IS NULL OR active = $2)
           ORDER BY sort_order, lower(name), id`,
    values: [branchId, active ?? null],
  })).rows;
}

/**
 * One rider with what he owes now (5.3): OUT hand-overs + change not back. UI Counter 8: `away` = OUT without a return, the only
 * ones that can be late; a returned order is still owed.
 */
const RIDER_ROW_SELECT = `SELECT r.id, r.name, r.phone, r.note, r.active,
  COALESCE(h.n, 0) AS out_orders, COALESCE(h.due, 0)::numeric(14,2)::text AS orders_due,
  COALESCE(c.amount, 0)::numeric(14,2)::text AS change_out,
  (COALESCE(h.due, 0) + COALESCE(c.amount, 0))::numeric(14,2)::text AS outstanding,
  ${ts('LEAST(h.oldest, c.oldest)')} AS oldest_handed_at, ${ts('h.next_due')} AS next_due_at,
  COALESCE(h.away, 0) AS away_orders, ${ts('h.away_since')} AS away_since, CASE WHEN h.away = 0 THEN ${ts('h.returned_at')} END AS returned_at,
  pos_rider_debt(r.id)::text AS debt,
  r.live_version::text AS live_version
FROM pos_rider r
LEFT JOIN LATERAL (SELECT count(*)::int AS n, sum(x.amount_due) AS due, min(s.handed_at) AS oldest,
                          min(x.due_at) FILTER (WHERE x.returned_at IS NULL) AS next_due, count(*) FILTER (WHERE x.returned_at IS NULL)::int AS away,
                          min(s.handed_at) FILTER (WHERE x.returned_at IS NULL) AS away_since, max(x.returned_at) AS returned_at
                   FROM pos_rider_handover x JOIN pos_rider_slip s ON s.id = x.slip_id
                   WHERE x.rider_id = r.id AND x.status = 'OUT') h ON true
LEFT JOIN LATERAL (SELECT sum(s.change_amount) AS amount, min(s.handed_at) AS oldest FROM pos_rider_slip s
                   WHERE s.rider_id = r.id AND s.change_amount > 0 AND s.change_settlement_id IS NULL
                     AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl WHERE wl.slip_id = s.id)) c ON true`;

export async function readRiderRow(db: Db, branchId: string, id: string): Promise<RiderRow | null> {
  return (await db.query<RiderRow>({
    name: 'pos4-rider-row', text: `${RIDER_ROW_SELECT} WHERE r.id = $1 AND r.branch_id = $2`, values: [id, branchId],
  })).rows[0] ?? null;
}

/**
 * Riders of the branch: `mode` ALL (every rider, by name), ACTIVE_OR_OWING
 * (start data: active riders and any inactive one who still owes), or the
 * outstanding list (6.8: who owes or is out first, then the other active ones).
 */
export async function listRiderRows(db: Db, branchId: string, mode: 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ACTIVE_OR_OWING' | 'OUTSTANDING'): Promise<RiderRow[]> {
  const where = {
    ALL: 'true', ACTIVE: 'r.active', INACTIVE: 'NOT r.active',
    ACTIVE_OR_OWING: '(r.active OR COALESCE(h.n, 0) > 0 OR COALESCE(c.amount, 0) > 0)',
    OUTSTANDING: '(r.active OR COALESCE(h.n, 0) > 0 OR COALESCE(c.amount, 0) > 0)',
  }[mode];
  const order = mode === 'OUTSTANDING'
    ? `(COALESCE(h.n, 0) > 0 OR COALESCE(c.amount, 0) > 0) DESC, h.next_due NULLS LAST, lower(r.name), r.id`
    : 'lower(r.name), r.id';
  return (await db.query<RiderRow>({
    name: `pos4-rider-rows-${mode.toLowerCase()}`,
    text: `${RIDER_ROW_SELECT} WHERE r.branch_id = $1 AND ${where} ORDER BY ${order}`,
    values: [branchId],
  })).rows;
}

/** The full hand-over shape (6.2); `brief` drops the customer's phone and address (review MINOR-3). */
const HANDOVER_SELECT = `SELECT h.id, h.slip_id, sl.slip_number::int AS slip_number, h.rider_id, r.name AS rider_name,
  h.order_id, o.order_number::int AS order_number, o.token_no,
  COALESCE(o.customer_name, '') AS customer_name, COALESCE(o.customer_phone, '') AS customer_phone,
  COALESCE(o.delivery_address, '') AS delivery_address,
  jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur) AS area, h.return_minutes,
  ${ts('sl.handed_at')} AS handed_at, ${ts('h.due_at')} AS due_at, hu.display_name AS handed_by_name,
  h.paid_before, h.subtotal::text AS subtotal, h.delivery_charge::text AS delivery_charge,
  h.tax_mode, h.tax_rate::text AS tax_rate, h.tax_label, h.tax_amount::text AS tax_amount, h.amount_due::text AS amount_due, h.digital_due::text AS digital_total,
  h.status, ${ts('h.settled_at')} AS settled_at, to_char(d.business_date, 'YYYY-MM-DD') AS business_date,
  CASE WHEN t.id IS NULL THEN NULL ELSE jsonb_build_object('id', t.id, 'receipt_number', t.receipt_number, 'received_by_name', tu.display_name,
    'counter_name', tc.name) END AS receipt,
  ${ts('h.delivered_at')} AS delivered_at, dvu.display_name AS delivered_by_name,
  ${ts('h.returned_at')} AS returned_at, rtu.display_name AS returned_by_name
FROM pos_rider_handover h
JOIN pos_rider_slip sl ON sl.id = h.slip_id
JOIN pos_rider r ON r.id = h.rider_id
JOIN pos_order o ON o.id = h.order_id
JOIN pos_delivery_area a ON a.id = h.delivery_area_id
JOIN pos_business_day d ON d.id = h.business_day_id
JOIN app_user hu ON hu.id = sl.handed_by
LEFT JOIN pos_rider_settlement t ON t.id = h.settlement_id
LEFT JOIN app_user tu ON tu.id = t.received_by
LEFT JOIN pos_shift tsh ON tsh.id = t.shift_id
LEFT JOIN pos_counter tc ON tc.id = tsh.pos_counter_id
LEFT JOIN app_user dvu ON dvu.id = h.delivered_by
LEFT JOIN app_user rtu ON rtu.id = h.returned_by`;

interface HandoverDb extends Omit<RiderHandover, 'tax'> {
  tax_mode: TaxSetting['mode'] | null; tax_rate: string | null; tax_label: string | null; tax_amount: string | null;
}
export const toHandover = (row: HandoverDb): RiderHandover => {
  const { tax_mode: mode, tax_rate: rate, tax_label: label, tax_amount: amount, ...rest } = row;
  return { ...rest, tax: mode ? { mode, rate: rate!, label: label!, amount: amount! } : null };
};
export const brief = (handover: RiderHandover): RiderHandoverBrief => {
  const { customer_phone: _phone, delivery_address: _address, ...rest } = handover;
  void _phone; void _address;
  return rest;
};

/** Hand-overs by id (in the given order is not kept: oldest due first). */
export async function readHandovers(db: Db, ids: string[]): Promise<RiderHandover[]> {
  if (ids.length === 0) return [];
  return (await db.query<HandoverDb>({
    name: 'pos4-handovers-by-id', text: `${HANDOVER_SELECT} WHERE h.id = ANY($1::uuid[]) ORDER BY h.due_at, h.id`, values: [ids],
  })).rows.map(toHandover);
}

export async function readHandoversOfOrders(db: Db, orderIds: string[]): Promise<RiderHandover[]> {
  if (orderIds.length === 0) return [];
  return (await db.query<HandoverDb>({
    name: 'pos4-handovers-by-order', text: `${HANDOVER_SELECT} WHERE h.order_id = ANY($1::uuid[]) ORDER BY h.due_at, h.id`, values: [orderIds],
  })).rows.map(toHandover);
}

/** The OUT hand-overs of one rider (any day), oldest due first. */
async function outHandoversOfRider(db: Db, riderId: string): Promise<RiderHandover[]> {
  return (await db.query<HandoverDb>({
    name: 'pos4-rider-out-handovers', text: `${HANDOVER_SELECT} WHERE h.rider_id = $1 AND h.status = 'OUT' ORDER BY h.due_at, h.id`, values: [riderId],
  })).rows.map(toHandover);
}

/** UI Counter 8: those of them without a return. */
export const awayHandoversOfRider = async (db: Db, riderId: string) => (await outHandoversOfRider(db, riderId)).filter(h => h.returned_at === null);

const CHANGE_SELECT = `SELECT s.id AS slip_id, s.slip_number::int AS slip_number, s.change_amount::text AS amount, ${ts('s.handed_at')} AS handed_at,
  u.display_name AS handed_by_name, c.name AS counter_name, r.name AS rider_name
FROM pos_rider_slip s
JOIN app_user u ON u.id = s.handed_by
JOIN pos_shift sh ON sh.id = s.shift_id
JOIN pos_counter c ON c.id = sh.pos_counter_id
JOIN pos_rider r ON r.id = s.rider_id`;

/** The outstanding of one rider (6.8): his row, OUT hand-overs and change not back, oldest first. */
export async function readOutstanding(db: Db, branchId: string, riderId: string): Promise<RiderOutstanding | null> {
  const rider = await readRiderRow(db, branchId, riderId);
  if (!rider) return null;
  const handovers = await outHandoversOfRider(db, riderId);
  const change = (await db.query<ChangeOut & { rider_name: string }>({
    name: 'pos4-rider-change-out',
    text: `${CHANGE_SELECT} WHERE s.rider_id = $1 AND s.change_amount > 0 AND s.change_settlement_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl WHERE wl.slip_id = s.id) ORDER BY s.handed_at, s.id`,
    values: [riderId],
  })).rows.map(({ rider_name: _name, ...row }) => { void _name; return row; });
  const now = (await db.query<{ t: string }>({ name: 'pos4-server-time', text: `SELECT ${ts('clock_timestamp()')} AS t` })).rows[0]!.t;
  return { rider, handovers, change, server_time: now };
}

/** A rider slip (6.6, 13.1) as stored, with its hand-overs in their current state. */
export async function readSlip(db: Db, branchId: string, id: string): Promise<RiderSlip | null> {
  const head = (await db.query<Omit<RiderSlip, 'handovers' | 'orders_due' | 'bring_back' | 'due_by'>>({
    name: 'pos4-slip',
    text: `SELECT s.id, s.slip_number::int AS slip_number, s.business_day_id,
                  jsonb_build_object('id', r.id, 'name', r.name, 'phone', r.phone) AS rider,
                  u.display_name AS handed_by_name, c.name AS counter_name, ${ts('s.handed_at')} AS handed_at,
                  s.change_amount::text AS change_amount,
                  CASE WHEN t.id IS NULL THEN NULL ELSE jsonb_build_object('receipt_number', t.receipt_number, 'at', ${ts('s.change_returned_at')}) END
                    AS change_back
           FROM pos_rider_slip s
           JOIN pos_rider r ON r.id = s.rider_id
           JOIN app_user u ON u.id = s.handed_by
           LEFT JOIN pos_shift sh ON sh.id = s.shift_id
           LEFT JOIN pos_counter c ON c.id = sh.pos_counter_id
           LEFT JOIN pos_rider_settlement t ON t.id = s.change_settlement_id
           WHERE s.id = $1 AND s.branch_id = $2`,
    values: [id, branchId],
  })).rows[0];
  if (!head) return null;
  const handovers = (await db.query<HandoverDb>({
    name: 'pos4-slip-handovers', text: `${HANDOVER_SELECT} WHERE h.slip_id = $1 ORDER BY o.order_number, h.id`, values: [id],
  })).rows.map(toHandover);
  const due = handovers.reduce((sum, h) => sum + paisa(h.amount_due), 0n);
  const dueBy = handovers.map(h => h.due_at).sort().at(-1) ?? head.handed_at;
  return { ...head, handovers, orders_due: money(due), bring_back: money(due + paisa(head.change_amount)), due_by: dueBy };
}

/** A rider receipt (6.7, 13.4) as stored. */
export async function readReceipt(db: Db, branchId: string, id: string): Promise<RiderReceipt | null> {
  const row = (await db.query<ReceiptDb>({
    name: 'pos4-receipt', text: `${RECEIPT_SELECT} WHERE t.id = $1 AND t.branch_id = $2`, values: [id, branchId],
  })).rows[0];
  return row ? toReceipt(row) : null;
}
export type ReceiptDb = Omit<RiderReceipt, 'lines'> & { lines: (Omit<RiderReceipt['lines'][number], 'bill_label'> & { bill_mark: string | null })[] };
export const toReceipt = <T extends ReceiptDb>(row: T): Omit<T, 'lines'> & Pick<RiderReceipt, 'lines'> => ({ ...row, lines: row.lines.map(withLabel) });

export const RECEIPT_SELECT = `SELECT t.id, t.receipt_number::int AS receipt_number, jsonb_build_object('id', r.id, 'name', r.name, 'phone', r.phone) AS rider,
  u.display_name AS received_by_name, c.name AS counter_name, t.shift_id, ${ts('t.created_at')} AS created_at,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('handover_id', h.id, 'order_number', o.order_number, 'token_no', o.token_no,
              'customer_name', COALESCE(o.customer_name, ''), 'area_name', a.name, 'paid_before', h.paid_before, 'amount', h.amount_due::text,
              'method_name', p.method_name, 'method_kind', p.method_kind, 'reference', p.reference, 'bill_number', b.bill_number, 'bill_mark', b.bill_mark, 'received', COALESCE(b.total, h.amount_due)::text)
              ORDER BY o.order_number, h.id)
            FROM pos_rider_handover h JOIN pos_order o ON o.id = h.order_id JOIN pos_delivery_area a ON a.id = h.delivery_area_id
            LEFT JOIN pos_bill b ON b.order_id = h.order_id AND b.rider_settlement_id = t.id
            LEFT JOIN pos_payment p ON p.bill_id = b.id
            WHERE h.settlement_id = t.id), '[]'::jsonb) AS lines,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('slip_number', s.slip_number, 'amount', s.change_amount::text) ORDER BY s.slip_number)
            FROM pos_rider_slip s WHERE s.change_settlement_id = t.id), '[]'::jsonb) AS change_back,
  t.orders_total::text AS orders_total, t.change_total::text AS change_total, t.cash_total::text AS cash_total,
  (t.orders_total + t.change_total - t.cash_total)::numeric(14,2)::text AS non_cash_total, t.note
FROM pos_rider_settlement t
JOIN pos_rider r ON r.id = t.rider_id
JOIN app_user u ON u.id = t.received_by
JOIN pos_shift sh ON sh.id = t.shift_id
JOIN pos_counter c ON c.id = sh.pos_counter_id`;

/**
 * What is out with riders, branch-wide (6.10, PKQ-43): every OUT hand-over and
 * every change not back, of any day; the figures and the digest (19, MINOR-2)
 * the closer confirms. A caller without `pos.rider.view` gets the count only
 * (review fix MINOR-1, 22); closing with riders out needs the override and the view.
 */
export async function readRidersOut(db: Db, branchId: string, caller: { canOverride: boolean; canView: boolean }): Promise<RidersOut> {
  const head = (await db.query<{ handovers: number; orders_due: string; change_slips: number; change_out: string; out_digest: string }>({
    name: 'pos4-riders-out-figures',
    text: `SELECT (SELECT count(*)::int FROM pos_rider_handover WHERE branch_id = $1 AND status = 'OUT') AS handovers,
                  (SELECT COALESCE(sum(amount_due), 0)::numeric(14,2)::text FROM pos_rider_handover WHERE branch_id = $1 AND status = 'OUT') AS orders_due,
                  (SELECT count(*)::int FROM pos_rider_slip s WHERE s.branch_id = $1 AND s.change_amount > 0 AND s.change_settlement_id IS NULL
                    AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl WHERE wl.slip_id = s.id)) AS change_slips,
                  (SELECT COALESCE(sum(s.change_amount), 0)::numeric(14,2)::text FROM pos_rider_slip s
                    WHERE s.branch_id = $1 AND s.change_amount > 0 AND s.change_settlement_id IS NULL
                    AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl WHERE wl.slip_id = s.id)) AS change_out,
                  pos_riders_out_digest($1) AS out_digest`,
    values: [branchId],
  })).rows[0]!;
  const canOverride = caller.canOverride && caller.canView;
  // Review fix MINOR-1 (22): without pos.rider.view only the count (no names, no amounts, nothing to confirm).
  if (!caller.canView) {
    return { count: head.handovers + head.change_slips, handovers: [], change: [], riders: [], confirm: null, can_close_with_riders_out: false };
  }
  if (head.handovers === 0 && head.change_slips === 0) {
    return { count: 0, handovers: [], change: [], riders: [], confirm: head, can_close_with_riders_out: canOverride };
  }
  const handovers = (await db.query<HandoverDb>({
    name: 'pos4-riders-out-handovers', text: `${HANDOVER_SELECT} WHERE h.branch_id = $1 AND h.status = 'OUT' ORDER BY h.due_at, h.id LIMIT 50`,
    values: [branchId],
  })).rows.map(row => brief(toHandover(row)));
  const change = (await db.query<ChangeOut & { rider_name: string }>({
    name: 'pos4-riders-out-change',
    // Review fix Nit-1 (22): at most 50, as the hand-overs; the rest = confirm.change_slips - change.length.
    text: `${CHANGE_SELECT} WHERE s.branch_id = $1 AND s.change_amount > 0 AND s.change_settlement_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl WHERE wl.slip_id = s.id) ORDER BY s.handed_at, s.id LIMIT 50`,
    values: [branchId],
  })).rows;
  const riders = (await listRiderRows(db, branchId, 'OUTSTANDING'))
    .filter(r => r.out_orders > 0 || paisa(r.change_out) > 0n)
    .map(r => ({ rider_id: r.id, name: r.name, out_orders: r.out_orders, orders_due: r.orders_due, change_out: r.change_out, outstanding: r.outstanding }));
  return { count: head.handovers + head.change_slips, handovers, change, riders, confirm: head, can_close_with_riders_out: canOverride };
}

export { HANDOVER_SELECT, type HandoverDb };
