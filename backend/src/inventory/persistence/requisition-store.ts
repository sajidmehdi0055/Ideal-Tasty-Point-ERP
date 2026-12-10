import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { Requisition, RequisitionLine, RequisitionTransferRef } from '../domain/requisition.js';
import type { RequisitionLineSnapshot, RequisitionSnapshot } from './outbox-events.js';

/**
 * Shared reads and writes of a kitchen demand (ADR-0019 D-03), used by the
 * demand repository and by the transfer repository (cancel of a demand
 * transfer). Everything a line shows about progress comes from the
 * stock_requisition_line_progress view: derived, never stored.
 */
type Queryable = Pick<Pool | PoolClient, 'query'>;

type HeaderRow = Omit<Requisition, 'needed_by' | 'created_at' | 'updated_at' | 'lines' | 'transfers'>
  & { needed_by: Date | null; created_at: Date; updated_at: Date };
type LineRow = Omit<RequisitionLine, 'decided_at'> & { decided_at: Date | null };
type TransferRow = Omit<RequisitionTransferRef, 'created_at'> & { created_at: Date };

const Q = (expr: string, alias: string) => `(${expr})::numeric(18,6)::text AS ${alias}`;

/**
 * Branch-scoped demand header, optionally row-locked (lock order 1.6: the
 * demand first). `scope` = the caller's kitchen set (Kitchen users) or null.
 */
export async function selectRequisitionHeader(
  db: Queryable, id: string, branchId: string, scope: string[] | null, lock: boolean,
): Promise<HeaderRow | null> {
  const result = await db.query<HeaderRow>(
    `SELECT r.id, r.requisition_number, k.branch_id, r.kitchen_location_id, k.name AS kitchen_location_name,
            r.needed_by, r.note, r.status, r.status_reason, r.created_by, u.display_name AS created_by_name,
            r.created_at, r.updated_at, r.live_version::text AS live_version
     FROM stock_requisition r
     JOIN stock_location k ON k.id = r.kitchen_location_id
     LEFT JOIN app_user u ON u.id::text = r.created_by
     WHERE r.id = $1 AND k.branch_id = $2 AND ($3::uuid[] IS NULL OR r.kitchen_location_id = ANY($3::uuid[]))
     ${lock ? 'FOR UPDATE OF r' : ''}`,
    [id, branchId, scope],
  );
  return result.rows[0] ?? null;
}

export async function loadRequisitionLines(db: Queryable, requisitionId: string): Promise<RequisitionLine[]> {
  const result = await db.query<LineRow>(
    `SELECT l.id, l.line_no, l.item_id, im.item_code, im.item_name, um.name AS base_uom,
            ${Q('l.requested_quantity', 'requested_quantity')}, l.note,
            p.approval_state,
            CASE WHEN d.decision = 'APPROVE' THEN d.approved_quantity::numeric(18,6)::text END AS approved_quantity,
            d.reason AS decision_reason, d.decided_by, du.display_name AS decided_by_name, d.created_at AS decided_at,
            ${Q('p.allowed_quantity', 'allowed_quantity')}, ${Q('p.sent_quantity', 'sent_quantity')},
            ${Q('p.closed_quantity', 'closed_quantity')}, p.closed, c.reason AS close_reason,
            ${Q('p.can_send_quantity', 'can_send_quantity')}, ${Q('p.open_quantity', 'open_quantity')},
            av.via AS decided_via
     FROM stock_requisition_line l
     JOIN stock_requisition_line_progress p ON p.line_id = l.id
     JOIN item_master im ON im.id = l.item_id
     JOIN uom_master um ON um.id = im.base_uom_id
     LEFT JOIN stock_requisition_decision d ON d.stock_requisition_line_id = l.id
     LEFT JOIN app_user du ON du.id::text = d.decided_by
     -- P1b (design 4.4 "Audit"): a decision taken from a notification, from the APPLIED notification_action row
     -- the same transaction wrote (stock_requisition_audit is insert-only for the runtime role).
     LEFT JOIN LATERAL (SELECT jsonb_build_object('channel', na.channel, 'device_label', na.device_label) AS via
                        FROM notification_action na
                        WHERE d.id IS NOT NULL AND na.entity_type = 'REQUISITION' AND na.entity_id = l.stock_requisition_id
                          AND na.outcome = 'APPLIED' AND na.user_id::text = d.decided_by AND na.occurred_at >= d.created_at
                        ORDER BY na.occurred_at, na.id LIMIT 1) av ON true
     -- Q-047: a line may have several closures; the reason shown is the latest one's.
     LEFT JOIN LATERAL (SELECT reason FROM stock_requisition_line_closure
                        WHERE stock_requisition_line_id = l.id ORDER BY created_at DESC, id DESC LIMIT 1) c ON true
     WHERE l.stock_requisition_id = $1
     ORDER BY l.line_no`,
    [requisitionId],
  );
  return result.rows.map(row => ({ ...row, decided_at: row.decided_at ? row.decided_at.toISOString() : null }));
}

async function loadTransfers(db: Queryable, requisitionId: string): Promise<RequisitionTransferRef[]> {
  const result = await db.query<TransferRow>(
    `SELECT st.id, st.transfer_number, st.status, st.from_location_id, f.name AS from_location_name,
            st.to_location_id, t.name AS to_location_name, st.created_at
     FROM stock_transfer st JOIN stock_location f ON f.id = st.from_location_id JOIN stock_location t ON t.id = st.to_location_id
     WHERE st.stock_requisition_id = $1
     ORDER BY st.created_at, st.transfer_number`,
    [requisitionId],
  );
  return result.rows.map(row => ({ ...row, created_at: row.created_at.toISOString() }));
}

export async function requisitionDetail(db: Queryable, header: HeaderRow): Promise<Requisition> {
  return {
    ...header,
    needed_by: header.needed_by ? header.needed_by.toISOString() : null,
    created_at: header.created_at.toISOString(),
    updated_at: header.updated_at.toISOString(),
    lines: await loadRequisitionLines(db, header.id),
    transfers: await loadTransfers(db, header.id),
  };
}

/** Re-reads the demand (unlocked; the caller already holds the lock when it matters). */
export async function loadRequisition(db: Queryable, id: string, branchId: string, scope: string[] | null): Promise<Requisition | null> {
  const header = await selectRequisitionHeader(db, id, branchId, scope, false);
  return header ? requisitionDetail(db, header) : null;
}

/**
 * Stores the status derived from the lines and stamps updated_at, in the
 * same transaction as the change (a CANCELLED demand is left alone). The
 * commit-time check refuses any other value.
 */
export async function refreshRequisitionStatus(client: PoolClient, id: string): Promise<void> {
  await client.query(
    `UPDATE stock_requisition SET status = inventory_requisition_derived_status(id), updated_at = clock_timestamp()
     WHERE id = $1 AND status <> 'CANCELLED'`,
    [id],
  );
}

export type RequisitionAuditAction = 'CREATE' | 'DECIDE' | 'SEND' | 'CLOSE_LINES' | 'CANCEL' | 'TRANSFER_CANCELLED';

/** Append-only demand history: full before/after snapshots (lines with progress, linked transfers). */
export async function appendRequisitionAudit(
  client: PoolClient, auth: AuthContext, action: RequisitionAuditAction,
  before: Requisition | null, after: Requisition, extra: Record<string, unknown> = {},
): Promise<void> {
  await client.query(
    `INSERT INTO stock_requisition_audit (id, stock_requisition_id, branch_id, actor_id, actor_role, action, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [randomUUID(), after.id, auth.branchId, auth.userId, auth.role, action,
      before === null ? null : JSON.stringify(before), JSON.stringify({ ...after, ...extra })],
  );
}

/**
 * The demand snapshots the notification events need (P1 design 6.2), for many
 * demands in two queries (headers, then all their lines): the item-setting
 * hook reads every affected demand before and after the change this way.
 */
export async function loadRequisitionSnapshots(db: Queryable, ids: string[], branchId: string): Promise<Map<string, RequisitionSnapshot>> {
  if (ids.length === 0) return new Map();
  const headers = await db.query<Omit<RequisitionSnapshot, 'lines' | 'needed_by'> & { needed_by: Date | null }>(
    `SELECT r.id, r.requisition_number, r.kitchen_location_id, k.name AS kitchen_location_name, r.needed_by, r.status,
            u.display_name AS created_by_name
     FROM stock_requisition r JOIN stock_location k ON k.id = r.kitchen_location_id
     LEFT JOIN app_user u ON u.id::text = r.created_by
     WHERE r.id = ANY($1::uuid[]) AND k.branch_id = $2`,
    [ids, branchId],
  );
  const lines = await db.query<RequisitionLineSnapshot & { stock_requisition_id: string }>(
    `SELECT l.stock_requisition_id, l.id, im.item_code, im.item_name, um.name AS base_uom, ${Q('l.requested_quantity', 'requested_quantity')},
            p.approval_state, p.closed, ${Q('p.can_send_quantity', 'can_send_quantity')}
     FROM stock_requisition_line l
     JOIN stock_requisition_line_progress p ON p.line_id = l.id
     JOIN item_master im ON im.id = l.item_id
     JOIN uom_master um ON um.id = im.base_uom_id
     WHERE l.stock_requisition_id = ANY($1::uuid[])
     ORDER BY l.stock_requisition_id, l.line_no`,
    [ids],
  );
  const result = new Map<string, RequisitionSnapshot>();
  for (const header of headers.rows) {
    result.set(header.id, { ...header, needed_by: header.needed_by ? header.needed_by.toISOString() : null, lines: [] });
  }
  for (const { stock_requisition_id: demandId, ...line } of lines.rows) result.get(demandId)?.lines.push(line);
  return result;
}
