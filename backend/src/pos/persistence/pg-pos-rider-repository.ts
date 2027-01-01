import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import type { PosRiderRepository } from '../application/rider-repository.js';
import type {
  AreaCreateInput, AreaPatchInput, ChargeChangeInput, DeliveryCorrectionInput, DispatcherQuery, HandoverInput, HandoversQuery, PlannedRiderInput, ReceiptInput,
  ReceiptsQuery, RiderCreateInput, RiderPatchInput,
} from '../domain/rider-schemas.js';
import type { RiderHubQuery } from '../domain/rider-hub.js';
import type { HandoverCandidate, RiderHandoverBrief, RiderOutstanding, RiderReceipt, RiderRow, RiderSlip } from '../domain/rider-types.js';
import { changeDeliveryCharge, correctDelivery } from './delivery-charge.js';
import { handOver } from './rider-handover.js';
import { receiveFromRider } from './rider-receipt.js';
import { markDelivered } from './rider-delivered.js';
import { returnRider } from './rider-return.js';
import { readDispatcher } from './rider-dispatcher-sql.js';
import { readRiderPerformance, readRiderReturned } from './rider-hub-store.js';
import { brief, HANDOVER_SELECT, listRiderRows, readOutstanding, readReceipt, readSlip, RECEIPT_SELECT, toHandover, toReceipt, type HandoverDb, type ReceiptDb } from './rider-sql.js';
import { areas, createArea, createRider, patchArea, patchRider, riderNotFound, riders, setPlannedRider } from './rider-store.js';
import { ts } from './sql-time.js';
import { NOT_CANCELLED_WHOLE } from './customer-figures-sql.js';
import { ORDER_DIGITAL, ORDER_ROW_FROM, ORDER_ROW_SELECT, toOrderRow, type OrderRowDb } from './order-sql.js';

/** PostgreSQL implementation of POS-4 (the same pool as POS-2 / POS-3 and the notifications module: live data and outbox). */
export class PgPosRiderRepository implements PosRiderRepository {
  constructor(private readonly pool: Pool) {}

  areas(active: boolean | undefined, auth: AuthContext) { return areas(this.pool, auth, active); }
  createArea(input: AreaCreateInput, auth: AuthContext) { return createArea(this.pool, auth, input); }
  patchArea(id: string, patch: AreaPatchInput, auth: AuthContext) { return patchArea(this.pool, auth, id, patch); }
  riders(active: boolean | undefined, auth: AuthContext) { return riders(this.pool, auth, active); }
  createRider(input: RiderCreateInput, auth: AuthContext) { return createRider(this.pool, auth, input); }
  patchRider(id: string, patch: RiderPatchInput, auth: AuthContext, options: { settledOnly?: boolean } = {}) {
    return patchRider(this.pool, auth, id, patch, options);
  }

  handOver(riderId: string, input: HandoverInput, retry: { key: string; hash: string }, auth: AuthContext) {
    return handOver(this.pool, auth, riderId, input, retry);
  }
  receive(riderId: string, input: ReceiptInput, retry: { key: string; hash: string }, auth: AuthContext) {
    return receiveFromRider(this.pool, auth, riderId, input, retry);
  }
  changeDeliveryCharge(orderId: string, input: ChargeChangeInput, auth: AuthContext) { return changeDeliveryCharge(this.pool, auth, orderId, input); }
  /** Mahir parity 1.11 (B3, B4). */
  setPlannedRider(orderId: string, input: PlannedRiderInput, auth: AuthContext) { return setPlannedRider(this.pool, auth, orderId, input); }
  correctDelivery(orderId: string, input: DeliveryCorrectionInput, auth: AuthContext) { return correctDelivery(this.pool, auth, orderId, input); }

  /**
   * Review fix Nit-2 (22): the OPEN day's delivery orders Ready or Done with a
   * delivery area, no hand-over, not cancelled whole and no credit approval waiting; oldest first,
   * at most 50 (the dialog adds them to the board's rows). No open day -> [].
   * Mahir 1.11 (B5): each row + its area, address and charge now (the plan is on the board row).
   */
  async handoverCandidates(auth: AuthContext): Promise<HandoverCandidate[]> {
    const rows = (await readerFor(this.pool).query<OrderRowDb & Omit<HandoverCandidate, keyof OrderRowDb>>({
      name: 'mahir113-handover-candidates',
      text: `${ORDER_ROW_SELECT}, o.delivery_area_id, (SELECT a.name FROM pos_delivery_area a WHERE a.id = o.delivery_area_id) AS delivery_area_name,
               o.delivery_address, pos_order_delivery_charge(o.id)::numeric(14,2)::text AS delivery_charge,
               (${ORDER_DIGITAL})::numeric(14,2)::text AS digital_total
             ${ORDER_ROW_FROM}
             JOIN pos_business_day d ON d.id = o.business_day_id AND d.status = 'OPEN'
             WHERE o.branch_id = $1 AND pos_order_delivery_like(o.order_type) AND (o.order_type <> 'MARKET_DELIVERY' OR o.paid_at IS NOT NULL)
               AND o.delivery_area_id IS NOT NULL AND rh.id IS NULL AND od.id IS NULL AND ${NOT_CANCELLED_WHOLE}
               AND o.kitchen_status IN ('READY', 'DONE')
               AND NOT EXISTS (SELECT 1 FROM pos_credit_request r WHERE r.order_id = o.id AND r.status = 'PENDING')
             ORDER BY o.created_at, o.id LIMIT 50`,
      values: [auth.branchId],
    })).rows;
    return rows.map(row => ({
      ...toOrderRow(row), delivery_area_id: row.delivery_area_id, delivery_area_name: row.delivery_area_name,
      delivery_address: row.delivery_address, delivery_charge: row.delivery_charge, digital_total: row.digital_total,
    }));
  }

  /** 6.8: every rider who owes or is out (late first), then the other active riders; one statement. */
  async outstandingList(auth: AuthContext): Promise<{ riders: RiderRow[]; server_time: string }> {
    const db = readerFor(this.pool);
    const rows = await listRiderRows(db, auth.branchId, 'OUTSTANDING');
    const now = (await db.query<{ t: string }>({ name: 'pos4-server-time', text: `SELECT ${ts('clock_timestamp()')} AS t` })).rows[0]!.t;
    return { riders: rows, server_time: now };
  }

  async outstanding(riderId: string, auth: AuthContext): Promise<RiderOutstanding> {
    const answer = await readOutstanding(readerFor(this.pool), auth.branchId, riderId);
    if (!answer) throw riderNotFound();
    return answer;
  }

  /**
   * 6.8 history: newest due first (OUT: oldest due first); default day: the
   * OPEN day, else the newest; status=OUT without day_id: every OUT
   * hand-over of the branch, of any day (carried ones included, PKQ-43).
   */
  async handovers(query: HandoversQuery, auth: AuthContext): Promise<Page<RiderHandoverBrief>> {
    const db = readerFor(this.pool);
    const anyDay = query.status === 'OUT' && query.day_id === undefined;
    const dayId = anyDay ? null : query.day_id ?? (await db.query<{ id: string }>({
      name: 'pos3-default-day',
      text: `SELECT id FROM pos_business_day WHERE branch_id = $1 ORDER BY (status = 'OPEN') DESC, opened_at DESC, id DESC LIMIT 1`,
      values: [auth.branchId],
    })).rows[0]?.id;
    if (!anyDay && !dayId) return { rows: [], next_cursor: null };
    const ascending = query.status === 'OUT' || query.late === true;
    const cursor = query.cursor ?? null;
    const rows = (await db.query<HandoverDb & { sort_text: string }>({
      name: `pos4-handover-history-${ascending ? 'asc' : 'desc'}`,
      text: `${HANDOVER_SELECT.replace('SELECT h.id,', 'SELECT h.due_at::text AS sort_text, h.id,')}
             WHERE h.branch_id = $1 AND ($2::uuid IS NULL OR h.business_day_id = $2) AND ($3::uuid IS NULL OR h.rider_id = $3)
               AND ($4::text IS NULL OR h.status = $4) AND (NOT $5::boolean OR (h.status = 'OUT' AND h.returned_at IS NULL AND h.due_at < clock_timestamp()))
               AND ($6::timestamptz IS NULL OR (h.due_at, h.id) ${ascending ? '>' : '<'} ($6::timestamptz, $7::uuid))
             ORDER BY h.due_at ${ascending ? 'ASC' : 'DESC'}, h.id ${ascending ? 'ASC' : 'DESC'} LIMIT $8`,
      values: [auth.branchId, dayId ?? null, query.rider_id ?? null, query.status ?? null, query.late === true, cursor?.[0] ?? null, cursor?.[1] ?? null,
        query.limit + 1],
    })).rows;
    return toPage(rows, query.limit, row => [row.sort_text, row.id], ({ sort_text: _s, ...row }) => { void _s; return brief(toHandover(row)); });
  }

  async slip(id: string, auth: AuthContext): Promise<RiderSlip> {
    const slip = await readSlip(readerFor(this.pool), auth.branchId, id);
    if (!slip) throw new AppError(404, 'RIDER_SLIP_NOT_FOUND', 'Rider slip not found');
    return slip;
  }

  async receipts(query: ReceiptsQuery, auth: AuthContext): Promise<Page<RiderReceipt>> {
    const cursor = query.cursor ?? null;
    const rows = (await readerFor(this.pool).query<ReceiptDb & { sort_text: string }>({
      name: 'pos4-receipts',
      text: `${RECEIPT_SELECT.replace('SELECT t.id,', 'SELECT t.created_at::text AS sort_text, t.id,')}
             WHERE t.branch_id = $1 AND ($2::uuid IS NULL OR sh.business_day_id = $2) AND ($3::uuid IS NULL OR t.rider_id = $3)
               AND ($4::timestamptz IS NULL OR (t.created_at, t.id) < ($4::timestamptz, $5::uuid))
             ORDER BY t.created_at DESC, t.id DESC LIMIT $6`,
      values: [auth.branchId, query.day_id ?? null, query.rider_id ?? null, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
    })).rows;
    return toPage(rows, query.limit, row => [row.sort_text, row.id], ({ sort_text: _s, ...row }) => { void _s; return toReceipt(row); });
  }

  async receipt(id: string, auth: AuthContext): Promise<RiderReceipt> {
    const receipt = await readReceipt(readerFor(this.pool), auth.branchId, id);
    if (!receipt) throw new AppError(404, 'RIDER_RECEIPT_NOT_FOUND', 'Rider receipt not found');
    return receipt;
  }

  /** Mahir parity 2.8: "Delivered" (rider-delivered.ts). */
  markDelivered(handoverId: string, retry: { key: string; hash: string }, auth: AuthContext) { return markDelivered(this.pool, auth, handoverId, retry); }

  /** UI Counter 8: "Rider wapas" (rider-return.ts). */
  returnRider(riderId: string, handoverIds: readonly string[], auth: AuthContext) { return returnRider(this.pool, auth, riderId, handoverIds); }

  /** Mahir parity 2.8: the Dispatcher (rider-dispatcher-sql.ts). */
  dispatcher(query: DispatcherQuery, auth: AuthContext) { return readDispatcher(readerFor(this.pool), auth.branchId, query.day_id); }

  /** Mahir parity 9.3: the rider hub (rider-hub-store.ts). */
  riderPerformance(query: RiderHubQuery, auth: AuthContext) { return readRiderPerformance(readerFor(this.pool), auth.branchId, query); }
  riderReturned(query: RiderHubQuery, auth: AuthContext) { return readRiderReturned(readerFor(this.pool), auth.branchId, query); }
}
