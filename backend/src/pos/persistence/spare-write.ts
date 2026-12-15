import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { TicketOutOfScope } from '../application/order-repository.js';
import type { Spare } from '../domain/approval-types.js';
import { kdsSpareFields, kdsTicketFields, posOrderFields } from '../domain/order-live.js';
import type { KdsTicket } from '../domain/order-types.js';
import { appendMoneyAudit } from './money-audit.js';
import { readCards, readOrderRow } from './order-sql.js';
import { saleConsumeInputs, sessionOf, stockFromSales } from './order-write.js';
import { mapPos5Race } from './pos5-common.js';
import { readSpares, SPARE_SELECT } from './pos5-sql.js';

/**
 * Spares (docs/engineering/pos-5-contract.md 2.4 "Use spare" / "Waste
 * spare", 5.3, 6.13; PKQ-68 / PKQ-69): "Use spare" on the department screen
 * marks a NEW line of the same size Ready from the spare (POS-6 deducts
 * nothing for that Ready); a Manager marks a spare Wasted with a reason; the
 * day close wastes what is left ("Unused at day close").
 */
const spareNotFound = () => new AppError(404, 'SPARE_NOT_FOUND', 'Spare not found');

/** A spare of the branch and, for a STATION, of its department (TicketOutOfScope: the service logs and answers 404). */
async function spareInScope(db: Pick<PoolClient, 'query'>, branchId: string, id: string, departmentScope: string | null): Promise<{ department_id: string }> {
  const spare = (await db.query<{ department_id: string }>({
    name: 'pos5-spare-scope', text: 'SELECT department_id FROM pos_spare WHERE id = $1 AND branch_id = $2', values: [id, branchId],
  })).rows[0];
  if (!spare) throw spareNotFound();
  if (departmentScope !== null && spare.department_id !== departmentScope) throw new TicketOutOfScope();
  return spare;
}

/** The KDS_SPARE rows of spares this transaction locked or wrote (and the order / ticket rows given), LAST. */
async function publishSpares(client: PoolClient, branchId: string, spareIds: string[], extra: { orderIds?: string[]; ticketIds?: string[] } = {}) {
  const spares = await readSpares(client, spareIds);
  const orders = [];
  for (const orderId of extra.orderIds ?? []) orders.push(await readOrderRow(client, orderId));
  const cards = await readCards(client, extra.ticketIds ?? []);
  const versions = await appendPosChanges(client, branchId, {
    orders: orders.map(row => ({ id: row.id, fields: posOrderFields(row) })),
    tickets: cards.map(card => ({ id: card.id, fields: kdsTicketFields(card) })),
    spares: spares.map(spare => ({ id: spare.id, fields: kdsSpareFields({ ...spare }) })),
  });
  return { spares, cards: cards.map(card => ({ ...card, live_version: versions.get(card.id) ?? card.live_version })) };
}

/** 6.13 POST /api/kds/spares/:id/use (2.4 "Use spare"). */
export async function useSpare(pool: Pool, auth: AuthContext, spareId: string, lineId: string, departmentScope: string | null): Promise<{ ticket: KdsTicket; spare: Spare }> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    await spareInScope(client, auth.branchId, spareId, departmentScope);
    const line = (await client.query<{ order_id: string; ticket_id: string | null }>({
      name: 'pos5-line-of-branch', text: 'SELECT order_id, ticket_id FROM pos_order_line WHERE id = $1 AND branch_id = $2', values: [lineId, auth.branchId],
    })).rows[0];
    if (!line) throw new AppError(404, 'POS_ORDER_LINE_NOT_FOUND', 'Order line not found', { line_id: lineId });
    // Locks: the order, the line's ticket, the spare (2.4).
    const order = (await client.query<{ kitchen_status: string; business_day_id: string }>({
      name: 'pos5-lock-order-of-line', text: 'SELECT kitchen_status, business_day_id FROM pos_order WHERE id = $1 FOR UPDATE', values: [line.order_id],
    })).rows[0]!;
    markRecordLocked(client, 'POS_ORDER', line.order_id);
    if (line.ticket_id) {
      await client.query({ name: 'pos2-lock-ticket', text: 'SELECT status FROM kds_ticket WHERE id = $1 FOR UPDATE', values: [line.ticket_id] });
      markRecordLocked(client, 'KDS_TICKET', line.ticket_id);
    }
    const spare = (await client.query<{ status: string; quantity: number; department_id: string; menu_item_size_id: string; business_day_id: string; used: number }>({
      name: 'pos5-lock-spare',
      text: `SELECT status, quantity, department_id, menu_item_size_id, business_day_id,
                    (SELECT COALESCE(sum(u.quantity), 0)::int FROM pos_spare_use u WHERE u.spare_id = s.id) AS used
             FROM pos_spare s WHERE id = $1 FOR UPDATE`,
      values: [spareId],
    })).rows[0]!;
    markRecordLocked(client, 'KDS_SPARE', spareId);
    if (spare.status !== 'OPEN') throw new AppError(409, 'SPARE_NOT_OPEN', 'This spare was used or wasted meanwhile', { spare: (await readSpares(client, [spareId]))[0] });
    const target = (await client.query<{ line_kind: string; status: string | null; quantity: number; department_id: string | null; menu_item_size_id: string;
      cancelled: number; ready_seq: number }>({
      name: 'pos5-spare-target-line',
      text: `SELECT line_kind, status, quantity, department_id, menu_item_size_id, pos_line_cancelled_quantity(id) AS cancelled, ready_seq
             FROM pos_order_line WHERE id = $1`,
      values: [lineId],
    })).rows[0]!;
    const unsuitable = (why: string) => new AppError(409, 'SPARE_NOT_SUITABLE', 'This spare is not for this line', { why });
    if (target.menu_item_size_id !== spare.menu_item_size_id) throw unsuitable('SIZE');
    if (target.department_id !== spare.department_id) throw unsuitable('DEPARTMENT');
    if (order.business_day_id !== spare.business_day_id) throw unsuitable('DAY');
    if (target.line_kind === 'DEAL' || target.status !== 'NEW' || order.kitchen_status === 'DONE') throw unsuitable('LINE_NOT_NEW');
    const need = target.quantity - target.cancelled;
    const left = spare.quantity - spare.used;
    if (need > left) throw new AppError(409, 'SPARE_TOO_SMALL', `Only ${left} left of this spare`, { left });
    // The line Ready (ready_seq + 1, by the user), then the ticket and the order as POS-2's Ready.
    const readySeq = (await client.query<{ ready_seq: number }>({
      name: 'pos5-line-ready-from-spare',
      text: `UPDATE pos_order_line SET status = 'READY', ready_seq = ready_seq + 1, ready_at = clock_timestamp(), ready_by = $2
             WHERE id = $1 RETURNING ready_seq`,
      values: [lineId, auth.userId],
    })).rows[0]!.ready_seq;
    if (line.ticket_id) {
      const t = (await client.query<{ status: string; any_new: boolean }>({
        name: 'pos5-ticket-after-ready',
        text: `SELECT t.status, EXISTS (SELECT 1 FROM pos_order_line l WHERE l.ticket_id = t.id AND l.status = 'NEW') AS any_new FROM kds_ticket t WHERE t.id = $1`,
        values: [line.ticket_id],
      })).rows[0]!;
      if (!t.any_new && t.status === 'NEW') {
        await client.query({
          name: 'pos2-ticket-ready', text: `UPDATE kds_ticket SET status = 'READY', ready_at = clock_timestamp(), ready_by = $2 WHERE id = $1`,
          values: [line.ticket_id, auth.userId],
        });
      }
    }
    const anyNew = (await client.query<{ any_new: boolean }>({
      name: 'pos2-order-any-new', text: `SELECT EXISTS (SELECT 1 FROM kds_ticket WHERE order_id = $1 AND status = 'NEW') AS any_new`, values: [line.order_id],
    })).rows[0]!.any_new;
    if (order.kitchen_status === 'IN_KITCHEN' && !anyNew) {
      await client.query({ name: 'pos2-order-ready', text: `UPDATE pos_order SET kitchen_status = 'READY', ready_at = clock_timestamp() WHERE id = $1`, values: [line.order_id] });
    }
    await client.query({
      name: 'pos5-insert-spare-use',
      text: `INSERT INTO pos_spare_use (id, branch_id, spare_id, line_id, ready_seq, quantity, used_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      values: [randomUUID(), auth.branchId, spareId, lineId, readySeq, need, auth.userId],
    });
    // POS-6 C5 (rule 3): this Ready came from the spare: FROM_SPARE, linked to the cancelled line's consumption, no movement.
    const sourceLineId = (await client.query<{ line_id: string }>({
      name: 'pos6-spare-source-line',
      text: 'SELECT cl.line_id FROM pos_spare s JOIN pos_cancellation_line cl ON cl.id = s.cancellation_line_id WHERE s.id = $1',
      values: [spareId],
    })).rows[0]!.line_id;
    const [saleInput] = await saleConsumeInputs(client, auth, [lineId], 'SPARE');
    await stockFromSales.consumeOnReady(client, { ...saleInput!, fromSpare: { spareId, sourceOrderLineId: sourceLineId } });
    if (need === left) {
      await client.query({
        name: 'pos5-spare-used', text: `UPDATE pos_spare SET status = 'USED', closed_by = $2 WHERE id = $1`, values: [spareId, auth.userId],
      });
    }
    if (line.ticket_id) {
      await client.query({
        name: 'pos5-ticket-audit-spare',
        text: `INSERT INTO kds_ticket_audit (id, branch_id, ticket_id, order_id, action, line_ids, actor_id, actor_role, session_id)
               VALUES ($1, $2, $3, $4, 'SPARE_USED', $5::uuid[], $6, $7, $8)`,
        values: [randomUUID(), auth.branchId, line.ticket_id, line.order_id, [lineId], auth.userId, auth.role, sessionOf(auth)],
      });
    }
    // The money audit has no STATION actor role (POS-3 CHECK): a department screen's use is in kds_ticket_audit only.
    if (auth.role !== 'STATION') {
      await appendMoneyAudit(client, auth, {
        entityType: 'SPARE', entityId: spareId, action: 'USE', before: { status: 'OPEN', used: spare.used },
        after: { line_id: lineId, order_id: line.order_id, quantity: need, ready_seq: readySeq, status: need === left ? 'USED' : 'OPEN' },
      });
    }
    const published = await publishSpares(client, auth.branchId, [spareId], { orderIds: [line.order_id], ticketIds: line.ticket_id ? [line.ticket_id] : [] });
    return { ticket: published.cards[0]!, spare: published.spares[0]! };
  }));
}

/** Marks OPEN spares WASTED with a reason (a Manager, or the day close), audits each; the caller publishes. */
export async function wasteSpares(client: PoolClient, auth: AuthContext, spareIds: string[], reason: string, via: 'MANAGER' | 'DAY_CLOSE'): Promise<void> {
  for (const spareId of spareIds) {
    markRecordLocked(client, 'KDS_SPARE', spareId);
    const before = (await client.query<{ used: number; quantity: number }>({
      name: 'pos5-waste-spare',
      text: `UPDATE pos_spare s SET status = 'WASTED', closed_by = $2, close_reason = $3 WHERE id = $1
             RETURNING quantity, (SELECT COALESCE(sum(u.quantity), 0)::int FROM pos_spare_use u WHERE u.spare_id = s.id) AS used`,
      values: [spareId, auth.userId, reason],
    })).rows[0]!;
    await appendMoneyAudit(client, auth, {
      entityType: 'SPARE', entityId: spareId, action: 'WASTE', before: { status: 'OPEN' },
      after: { status: 'WASTED', reason, wasted_quantity: before.quantity - before.used, via },
    });
  }
}

/** 6.13 POST /api/pos/spares/:id/waste (2.4 "Waste spare"). */
export async function wasteSpare(pool: Pool, auth: AuthContext, spareId: string, reason: string): Promise<{ spare: Spare }> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    await spareInScope(client, auth.branchId, spareId, null);
    const status = (await client.query<{ status: string }>({
      name: 'pos5-lock-spare-status', text: 'SELECT status FROM pos_spare WHERE id = $1 FOR UPDATE', values: [spareId],
    })).rows[0]!.status;
    if (status !== 'OPEN') throw new AppError(409, 'SPARE_NOT_OPEN', 'This spare is already used or wasted', { spare: (await readSpares(client, [spareId]))[0] });
    await wasteSpares(client, auth, [spareId], reason, 'MANAGER');
    const published = await publishSpares(client, auth.branchId, [spareId]);
    return { spare: published.spares[0]! };
  }));
}

/** The day close (2.4 "Day close"): every OPEN spare of the day WASTED "Unused at day close", published; before the day row. */
export async function wasteDaySpares(client: PoolClient, auth: AuthContext, dayId: string): Promise<string[]> {
  const ids = (await client.query<{ id: string }>({
    name: 'pos5-day-open-spares', text: `SELECT id FROM pos_spare WHERE business_day_id = $1 AND status = 'OPEN' ORDER BY id FOR UPDATE`, values: [dayId],
  })).rows.map(row => row.id);
  if (ids.length === 0) return [];
  await wasteSpares(client, auth, ids, 'Unused at day close', 'DAY_CLOSE');
  await publishSpares(client, auth.branchId, ids);
  return ids;
}

/** GET /api/pos/spares?day_id&status (default: the OPEN day, else the newest). */
export async function listSpares(pool: Pool, auth: AuthContext, query: { day_id?: string | undefined; status?: string | undefined }): Promise<Spare[]> {
  const db = readerFor(pool);
  const dayId = query.day_id ?? (await db.query<{ id: string }>({
    name: 'pos5-default-day',
    text: `SELECT id FROM pos_business_day WHERE branch_id = $1 ORDER BY (status = 'OPEN') DESC, opened_at DESC, id DESC LIMIT 1`,
    values: [auth.branchId],
  })).rows[0]?.id;
  if (!dayId) return [];
  return (await db.query<Spare>({
    name: 'pos5-spares-of-day',
    text: `${SPARE_SELECT} WHERE sp.branch_id = $1 AND sp.business_day_id = $2 AND ($3::text IS NULL OR sp.status = $3) ORDER BY sp.created_at, sp.id`,
    values: [auth.branchId, dayId, query.status ?? null],
  })).rows;
}

export { spareInScope };
