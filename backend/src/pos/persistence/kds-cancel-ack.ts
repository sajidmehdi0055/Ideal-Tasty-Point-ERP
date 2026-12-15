import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { TicketOutOfScope } from '../application/order-repository.js';
import { kdsTicketFields } from '../domain/order-live.js';
import type { KdsTicket } from '../domain/order-types.js';
import { readCards } from './order-sql.js';
import { sessionOf } from './order-write.js';

/**
 * "Seen" on a department screen (docs/engineering/pos-5-contract.md 2.4,
 * 6.8): every unseen cancellation line of the ticket gets seen_by (the screen
 * or the person); kds_ticket_audit CANCEL_SEEN; the card is published. Nothing
 * unseen -> the card, nothing written. A CANCELLED ticket answers null (the
 * card leaves the board).
 */
export async function ackCancel(pool: Pool, auth: AuthContext, ticketId: string, departmentScope: string | null): Promise<{ ticket: KdsTicket | null }> {
  return withRetriedTransaction(pool, async client => {
    const ticket = (await client.query<{ order_id: string; department_id: string; status: string }>({
      name: 'pos5-lock-ticket-ack', text: 'SELECT order_id, department_id, status FROM kds_ticket WHERE id = $1 AND branch_id = $2 FOR UPDATE',
      values: [ticketId, auth.branchId],
    })).rows[0];
    if (!ticket) throw new AppError(404, 'KDS_TICKET_NOT_FOUND', 'Ticket not found');
    if (departmentScope !== null && ticket.department_id !== departmentScope) throw new TicketOutOfScope();
    markRecordLocked(client, 'KDS_TICKET', ticketId);
    const seen = (await client.query<{ id: string }>({
      name: 'pos5-cancel-seen', text: 'UPDATE pos_cancellation_line SET seen_by = $2 WHERE ticket_id = $1 AND seen_at IS NULL RETURNING id',
      values: [ticketId, auth.userId],
    })).rows.map(row => row.id).sort();
    const card = (await readCards(client, [ticketId]))[0]!;
    if (seen.length === 0) return { ticket: ticket.status === 'CANCELLED' ? null : card };
    await client.query({
      name: 'pos5-ticket-audit-seen',
      text: `INSERT INTO kds_ticket_audit (id, branch_id, ticket_id, order_id, action, line_ids, actor_id, actor_role, session_id)
             VALUES ($1, $2, $3, $4, 'CANCEL_SEEN', $5::uuid[], $6, $7, $8)`,
      values: [randomUUID(), auth.branchId, ticketId, ticket.order_id, seen, auth.userId, auth.role, sessionOf(auth)],
    });
    const versions = await appendPosChanges(client, auth.branchId, { orders: [], tickets: [{ id: card.id, fields: kdsTicketFields(card) }] });
    return { ticket: ticket.status === 'CANCELLED' ? null : { ...card, live_version: versions.get(card.id) ?? card.live_version } };
  });
}
