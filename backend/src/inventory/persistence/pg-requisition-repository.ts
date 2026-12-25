import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { RequisitionRepository } from '../application/requisition-repository.js';
import type {
  Requisition, RequisitionCloseLinesInput, RequisitionCreateInput, RequisitionDecisionInput, RequisitionLine, RequisitionListQuery,
  RequisitionCounts, RequisitionSendInput, RequisitionSummary,
} from '../domain/requisition.js';
import type { StockTransfer } from '../domain/stock-transfer.js';
import type { PendingLine, PendingLinesQuery } from '../domain/issuance.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { decisionOutcome, emitRequisitionEvents } from './outbox-events.js';
import { withLiveVersion, writeLiveChanges } from './live-changes.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { sendTransfer, withTransferLabels } from './pg-stock-transfer-repository.js';
import {
  appendRequisitionAudit, loadRequisitionLines, refreshRequisitionStatus, requisitionDetail, selectRequisitionHeader,
} from './requisition-store.js';
import { readerFor, withTransaction } from './transaction.js';
import { likePattern, toPage, withoutCursorText, type Page } from '../domain/paging.js';

type SummaryRow = Omit<RequisitionSummary, 'needed_by' | 'created_at' | 'updated_at'>
  & { needed_by: Date | null; created_at: Date; updated_at: Date };
type Header = NonNullable<Awaited<ReturnType<typeof selectRequisitionHeader>>>;

const OPEN_STATUSES = ['OPEN', 'PARTLY_SENT'];

const statusConflict = (header: Header, action: string) => new AppError(409, 'REQUISITION_STATUS_CONFLICT',
  `Demand ${header.requisition_number} is ${header.status} and cannot be ${action}`);

/** Every requested line id must be a line of this demand (400 otherwise). */
function linesOf(before: Requisition, lineIds: string[]): RequisitionLine[] {
  const byId = new Map(before.lines.map(l => [l.id, l]));
  return lineIds.map((lineId, i) => {
    const line = byId.get(lineId);
    if (!line) throw new AppError(400, 'LINE_NOT_ON_REQUISITION', `lines[${i}]: line_id is not a line of demand ${before.requisition_number}`);
    return line;
  });
}

/** The decisions already taken on `lines` (409 ALREADY_DECIDED body, P1 notifications design 4.3). */
function existingDecisions(lines: RequisitionLine[]) {
  return lines.filter(l => l.approval_state === 'APPROVED' || l.approval_state === 'REJECTED').map(l => ({
    line_id: l.id,
    decision: l.approval_state === 'APPROVED' ? 'APPROVE' : 'REJECT',
    approved_quantity: l.approved_quantity,
    decided_by_name: l.decided_by_name,
    decided_at: l.decided_at,
  }));
}

/**
 * The demand list row (ADR-0021 A7) over a CTE `page(id)`: one definition for
 * the list API and for live data events (design 4.2).
 */
const REQUISITION_ROW_SELECT = `SELECT r.id, r.requisition_number, r.kitchen_location_id, k.name AS kitchen_location_name, r.needed_by, r.status,
    count(*)::int AS line_count,
    count(*) FILTER (WHERE r.status IN ('OPEN', 'PARTLY_SENT') AND p.approval_state = 'WAITING' AND NOT p.closed)::int AS lines_waiting,
    count(*) FILTER (WHERE r.status IN ('OPEN', 'PARTLY_SENT') AND p.can_send_quantity > 0)::int AS lines_ready,
    r.created_by, u.display_name AS created_by_name, r.created_at, r.updated_at, r.live_version::text AS live_version,
    r.created_at::text AS created_at_text
  FROM page
  JOIN stock_requisition r ON r.id = page.id
  JOIN stock_location k ON k.id = r.kitchen_location_id
  JOIN stock_requisition_line_progress p ON p.stock_requisition_id = r.id
  LEFT JOIN app_user u ON u.id::text = r.created_by
  GROUP BY r.id, k.name, u.display_name`;

function toSummary(row: SummaryRow & { created_at_text: string }): RequisitionSummary {
  const { created_at_text: _cursor, ...plain } = row;
  void _cursor;
  return {
    ...plain,
    needed_by: plain.needed_by ? plain.needed_by.toISOString() : null,
    created_at: plain.created_at.toISOString(),
    updated_at: plain.updated_at.toISOString(),
  };
}

/** List rows of the given demands (live data events). */
export async function requisitionRowsByIds(db: Pick<PoolClient, 'query'>, ids: string[]): Promise<RequisitionSummary[]> {
  const result = await db.query<SummaryRow & { created_at_text: string }>(
    `WITH page AS (SELECT unnest($1::uuid[]) AS id) ${REQUISITION_ROW_SELECT} ORDER BY r.id`, [ids],
  );
  return result.rows.map(toSummary);
}

/**
 * Locks the demand (first in the lock order, design 1.6) within the caller's
 * branch and kitchen set, and returns it with its lines and progress.
 */
async function lockDemand(client: PoolClient, id: string, auth: AuthContext): Promise<{ header: Header; before: Requisition } | null> {
  const header = await selectRequisitionHeader(client, id, auth.branchId, await allowedLocationIds(client, auth), true);
  if (!header) return null;
  markRecordLocked(client, 'REQUISITION', header.id);
  return { header, before: await requisitionDetail(client, header) };
}

async function finishChange(
  client: PoolClient, auth: AuthContext, header: Header, action: 'DECIDE' | 'SEND' | 'CLOSE_LINES',
  before: Requisition, extra: Record<string, unknown> = {},
): Promise<Requisition> {
  await refreshRequisitionStatus(client, header.id);
  const fresh = (await selectRequisitionHeader(client, header.id, auth.branchId, null, false))!;
  const after = await requisitionDetail(client, fresh);
  await appendRequisitionAudit(client, auth, action, before, after, extra);
  return after;
}

export class PgRequisitionRepository implements RequisitionRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: RequisitionCreateInput, auth: AuthContext): Promise<Requisition | null> {
    return withTransaction(this.pool, async (client) => {
      // 1. Which kitchen. A Kitchen user always asks for their own (D-02).
      let kitchenId: string;
      if (auth.role === 'KITCHEN') {
        const own = auth.kitchenLocationId ?? null;
        if (!own || (input.kitchen_location_id !== undefined && input.kitchen_location_id !== own)) {
          throw new AppError(403, 'NOT_YOUR_KITCHEN', 'A Kitchen login can only make demands for its own kitchen');
        }
        kitchenId = own;
      } else {
        if (input.kitchen_location_id === undefined) {
          throw new AppError(400, 'KITCHEN_LOCATION_REQUIRED', 'Choose the kitchen this demand is for');
        }
        kitchenId = input.kitchen_location_id;
      }
      // FOR SHARE: the kitchen cannot be deactivated while this demand is written.
      const kitchen = (await client.query<{ branch_id: string; location_type: string; active: boolean }>(
        'SELECT branch_id, location_type, active FROM stock_location WHERE id = $1 FOR SHARE', [kitchenId],
      )).rows[0];
      if (!kitchen || kitchen.branch_id !== auth.branchId) return null;
      const itemIds = [...new Set(input.lines.map(l => l.item_id))].sort();
      const items = await client.query<{ id: string; branch_id: string; active: boolean }>(
        'SELECT id, branch_id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [itemIds],
      );
      const itemById = new Map(items.rows.map(r => [r.id, r]));
      if (itemIds.some(itemId => itemById.get(itemId)?.branch_id !== auth.branchId)) return null;

      // 2. Status checks (ADR-0016 D-02).
      if (kitchen.location_type !== 'KITCHEN') {
        throw new AppError(409, 'KITCHEN_LOCATION_INVALID', 'A demand is made for a kitchen location');
      }
      if (!kitchen.active) throw new AppError(409, 'LOCATION_INACTIVE', 'A demand cannot be made for an inactive kitchen');
      input.lines.forEach((line, i) => {
        if (!itemById.get(line.item_id)?.active) throw new AppError(409, 'ITEM_INACTIVE', `lines[${i}]: item is inactive`);
      });

      // 3. Header (number and status by trigger), then the lines (approval snapshot by trigger).
      const id = randomUUID();
      await client.query(
        'INSERT INTO stock_requisition (id, kitchen_location_id, needed_by, note, created_by) VALUES ($1, $2, $3, $4, $5)',
        [id, kitchenId, input.needed_by ?? null, input.note ?? null, auth.userId],
      );
      for (const [i, line] of input.lines.entries()) {
        await client.query(
          `INSERT INTO stock_requisition_line (id, stock_requisition_id, line_no, item_id, requested_quantity, note)
           VALUES ($1, $2, $3, $4, $5::numeric, $6)`,
          [randomUUID(), id, i + 1, line.item_id, line.quantity, line.note ?? null],
        );
      }
      const header = (await selectRequisitionHeader(client, id, auth.branchId, null, false))!;
      const requisition = await requisitionDetail(client, header);
      await appendRequisitionAudit(client, auth, 'CREATE', null, requisition);
      await emitRequisitionEvents(client, auth, null, requisition, { key: 'create', approvalOutcome: 'CLOSED', readyOutcome: 'CLOSED' });
      // Live data (L1): the new row is invisible to others until commit, as good as its lock.
      markRecordLocked(client, 'REQUISITION', id);
      return withLiveVersion(requisition, await writeLiveChanges(client, auth, { requisitions: [requisition] }));
    });
  }

  async list(query: Omit<RequisitionListQuery, 'summary'>, auth: AuthContext): Promise<Page<RequisitionSummary>> {
    const db = readerFor(this.pool);
    const scope = await allowedLocationIds(this.pool, auth);
    const limit = query.limit;
    const cursor = query.cursor ?? null;
    // ADR-0021 (A7): the page of demands is chosen first (index on created_at, id), then only
    // those demands' lines are read through the progress view.
    const result = await db.query<SummaryRow & { created_at_text: string }>(
      `WITH page AS (
         SELECT r.id FROM stock_requisition r JOIN stock_location k ON k.id = r.kitchen_location_id
         WHERE k.branch_id = $1
           AND ($2::text[] IS NULL OR r.status = ANY($2::text[]))
           AND ($3::uuid IS NULL OR r.kitchen_location_id = $3)
           AND ($4::uuid[] IS NULL OR r.kitchen_location_id = ANY($4::uuid[]))
           AND ($7::text IS NULL OR r.requisition_number ILIKE $7 OR k.name ILIKE $7)
           AND ($8::timestamptz IS NULL OR (r.created_at, r.id) < ($8::timestamptz, $9::uuid))
           AND ($5::boolean IS NULL OR EXISTS (SELECT 1 FROM stock_requisition_line_progress p
                 WHERE p.stock_requisition_id = r.id AND r.status IN ('OPEN', 'PARTLY_SENT') AND p.approval_state = 'WAITING' AND NOT p.closed))
           AND ($6::boolean IS NULL OR EXISTS (SELECT 1 FROM stock_requisition_line_progress p
                 WHERE p.stock_requisition_id = r.id AND r.status IN ('OPEN', 'PARTLY_SENT') AND p.can_send_quantity > 0))
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT $10
       )
       ${REQUISITION_ROW_SELECT}
       ORDER BY r.created_at DESC, r.id DESC`,
      [auth.branchId, query.status ?? null, query.kitchen_location_id ?? null, scope,
        query.waiting_approval ?? null, query.can_send ?? null, query.search ? likePattern(query.search) : null,
        cursor?.[0] ?? null, cursor?.[1] ?? null, limit === undefined ? null : limit + 1],
    );
    const map = (row: (typeof result.rows)[number]): RequisitionSummary => {
      const plain = withoutCursorText(row);
      return {
        ...plain,
        needed_by: plain.needed_by ? plain.needed_by.toISOString() : null,
        created_at: plain.created_at.toISOString(),
        updated_at: plain.updated_at.toISOString(),
      };
    };
    if (limit === undefined) return { rows: result.rows.map(map), next_cursor: null };
    return toPage(result.rows, limit, row => [row.created_at_text, row.id], map);
  }

  async counts(auth: AuthContext): Promise<RequisitionCounts> {
    const db = readerFor(this.pool);
    const scope = await allowedLocationIds(this.pool, auth);
    // Open demands only go through the progress view (few); the total is a plain count.
    const result = await db.query<RequisitionCounts>(
      `WITH mine AS (
         SELECT r.id, r.status FROM stock_requisition r JOIN stock_location k ON k.id = r.kitchen_location_id
         WHERE k.branch_id = $1 AND ($2::uuid[] IS NULL OR r.kitchen_location_id = ANY($2::uuid[]))
       ), open_demands AS (
         SELECT m.id,
                bool_or(p.approval_state = 'WAITING' AND NOT p.closed) AS waiting,
                bool_or(p.can_send_quantity > 0) AS ready
         FROM mine m JOIN stock_requisition_line_progress p ON p.stock_requisition_id = m.id
         WHERE m.status IN ('OPEN', 'PARTLY_SENT')
         GROUP BY m.id
       )
       SELECT (SELECT count(*) FROM open_demands)::int AS open,
              (SELECT count(*) FROM open_demands WHERE waiting)::int AS waiting_approval,
              (SELECT count(*) FROM open_demands WHERE ready)::int AS can_send,
              (SELECT count(*) FROM mine)::int AS total`,
      [auth.branchId, scope],
    );
    return result.rows[0]!;
  }

  async pendingLines(query: PendingLinesQuery, sourceOnHand: boolean, auth: AuthContext): Promise<PendingLine[]> {
    const db = readerFor(this.pool);
    const scope = await allowedLocationIds(this.pool, auth);
    const source = sourceOnHand ? query.source_location_id ?? null : null;
    if (source !== null) {
      const found = await db.query('SELECT 1 FROM stock_location WHERE id = $1 AND branch_id = $2', [source, auth.branchId]);
      if (found.rowCount === 0 || (scope !== null && !scope.includes(source))) throw new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
    }
    const result = await db.query<Omit<PendingLine, 'requisition_created_at'> & { requisition_created_at: Date }>(
      `SELECT r.id::text AS requisition_id, r.requisition_number, r.created_at AS requisition_created_at,
              r.kitchen_location_id::text AS kitchen_location_id, k.name AS kitchen_location_name,
              l.id::text AS line_id, l.line_no, im.id::text AS item_id, im.item_code, im.item_name, um.name AS base_uom,
              p.requested_quantity::numeric(18,6)::text AS requested_quantity, p.allowed_quantity::numeric(18,6)::text AS allowed_quantity,
              p.sent_quantity::numeric(18,6)::text AS sent_quantity, p.closed_quantity::numeric(18,6)::text AS closed_quantity,
              p.can_send_quantity::numeric(18,6)::text AS pending_quantity,
              CASE WHEN $4::uuid IS NULL THEN NULL
                   ELSE COALESCE((SELECT sum(sm.quantity_delta) FROM stock_movement sm WHERE sm.location_id = $4 AND sm.item_id = l.item_id), 0)
                          ::numeric(18,6)::text END AS source_on_hand
       FROM stock_requisition r
       JOIN stock_location k ON k.id = r.kitchen_location_id
       JOIN stock_requisition_line_progress p ON p.stock_requisition_id = r.id
       JOIN stock_requisition_line l ON l.id = p.line_id
       JOIN item_master im ON im.id = l.item_id
       JOIN uom_master um ON um.id = im.base_uom_id
       WHERE k.branch_id = $1 AND r.status IN ('OPEN', 'PARTLY_SENT') AND p.can_send_quantity > 0
         AND ($2::uuid IS NULL OR r.kitchen_location_id = $2) AND ($3::uuid[] IS NULL OR r.kitchen_location_id = ANY($3::uuid[]))
       ORDER BY r.created_at, r.id, l.line_no`,
      [auth.branchId, query.kitchen_location_id ?? null, scope, source],
    );
    return result.rows.map(row => ({ ...row, requisition_created_at: row.requisition_created_at.toISOString() }));
  }

  async get(id: string, auth: AuthContext): Promise<Requisition | null> {
    const db = readerFor(this.pool);
    const header = await selectRequisitionHeader(db, id, auth.branchId, await allowedLocationIds(this.pool, auth), false);
    return header ? requisitionDetail(db, header) : null;
  }

  async decide(id: string, input: RequisitionDecisionInput, auth: AuthContext, via?: Record<string, unknown>): Promise<Requisition | null> {
    return withTransaction(this.pool, async (client) => {
      const locked = await lockDemand(client, id, auth);
      if (!locked) return null;
      const { header, before } = locked;
      if (!OPEN_STATUSES.includes(header.status)) throw statusConflict(header, 'decided');
      const lines = linesOf(before, input.lines.map(l => l.line_id));
      input.lines.forEach((entry, i) => {
        const line = lines[i]!;
        const ref = `line ${line.line_no} (${line.item_name})`;
        if (line.approval_state === 'NOT_NEEDED') throw new AppError(409, 'APPROVAL_NOT_NEEDED', `${ref} does not need approval`);
        if (line.approval_state !== 'WAITING') {
          // P1 notifications design 4.3: the body lists the existing decisions of the
          // requested lines, so a notification can say "Already approved by Ali at 10:42".
          throw new AppError(409, 'ALREADY_DECIDED', `${ref} was already ${line.approval_state.toLowerCase()}; a decision is final`,
            { lines: existingDecisions(lines) });
        }
        if (line.closed) throw new AppError(409, 'LINE_ALREADY_CLOSED', `${ref} was closed and cannot be decided`);
        if (entry.decision === 'REJECT' && entry.reason === undefined) {
          throw new AppError(400, 'REJECT_REASON_REQUIRED', `${ref}: a rejection needs a reason`);
        }
      });
      // Approved quantity: default the requested one; > 0, at least what was already sent, at most what was requested.
      const approvals = input.lines.map((entry, i) => (entry.decision === 'APPROVE' ? entry.approved_quantity ?? lines[i]!.requested_quantity : null));
      const checks = await client.query<{ ok: boolean | null }>(
        `SELECT CASE WHEN a IS NULL THEN NULL ELSE a::numeric > 0 AND a::numeric <= r::numeric AND a::numeric >= s::numeric END AS ok
         FROM unnest($1::text[], $2::text[], $3::text[]) WITH ORDINALITY AS t(a, r, s, n) ORDER BY n`,
        [approvals, lines.map(l => l.requested_quantity), lines.map(l => l.sent_quantity)],
      );
      checks.rows.forEach((row, i) => {
        if (row.ok === false) {
          const line = lines[i]!;
          throw new AppError(400, 'APPROVED_QUANTITY_INVALID',
            `line ${line.line_no} (${line.item_name}): approve more than 0, at least what was already sent (${line.sent_quantity}) and at most the requested ${line.requested_quantity}`);
        }
      });
      const decisionIds = input.lines.map(() => randomUUID());
      for (const [i, entry] of input.lines.entries()) {
        await client.query(
          `INSERT INTO stock_requisition_decision (id, stock_requisition_line_id, decision, approved_quantity, reason, decided_by)
           VALUES ($1, $2, $3, $4::numeric, $5, $6)`,
          [decisionIds[i], entry.line_id, entry.decision, approvals[i], entry.reason ?? null, auth.userId],
        );
      }
      const after = await finishChange(client, auth, header, 'DECIDE', before, via ? { via } : {});
      await emitRequisitionEvents(client, auth, before, after,
        { key: `decision:${decisionIds[0]}`, approvalOutcome: decisionOutcome(input.lines), readyOutcome: 'CLOSED' });
      return withLiveVersion(after, await writeLiveChanges(client, auth, { requisitions: [after] }));
    });
  }

  async send(id: string, input: RequisitionSendInput, auth: AuthContext): Promise<{ requisition: Requisition; transfer: StockTransfer } | null> {
    return withTransaction(this.pool, async (client) => {
      const locked = await lockDemand(client, id, auth);
      if (!locked) return null;
      const { header, before } = locked;
      if (!OPEN_STATUSES.includes(header.status)) throw statusConflict(header, 'sent from');

      // Where from and where to (OQ-1 refinement): into the demand's kitchen or
      // one of its own freezers, from outside that kitchen.
      const toId = input.to_location_id ?? header.kitchen_location_id;
      const places = await client.query<{ id: string; branch_id: string; kitchen: string | null }>(
        'SELECT id, branch_id, inventory_kitchen_of(id) AS kitchen FROM stock_location WHERE id = ANY($1::uuid[])',
        [[input.from_location_id, toId]],
      );
      const placeById = new Map(places.rows.map(r => [r.id, r]));
      const from = placeById.get(input.from_location_id);
      const to = placeById.get(toId);
      if (!from || !to || from.branch_id !== auth.branchId || to.branch_id !== auth.branchId) {
        throw new AppError(404, 'NOT_FOUND', 'Referenced location not found');
      }
      if (to.kitchen !== header.kitchen_location_id) {
        throw new AppError(409, 'DESTINATION_NOT_IN_KITCHEN', `Send to ${header.kitchen_location_name} or one of its own freezers`);
      }
      if (from.kitchen === header.kitchen_location_id) {
        throw new AppError(409, 'SOURCE_IN_SAME_KITCHEN', `Send from a store, not from ${header.kitchen_location_name} or its freezers`);
      }
      const lines = linesOf(before, input.lines.map(l => l.line_id));

      const result = await sendTransfer(client, {
        from_location_id: input.from_location_id,
        to_location_id: toId,
        confirmNegative: input.confirmNegative,
        lines: input.lines.map((entry, i) => ({ item_id: lines[i]!.item_id, quantity: entry.quantity })),
      }, auth, {
        requisitionId: header.id,
        lineIdByItem: new Map(lines.map(l => [l.item_id, l.id])),
        // Under the item locks: re-read what may still be sent (the demand lock
        // makes it final for this transaction) and check every line.
        validate: async () => {
          const current = new Map((await loadRequisitionLines(client, header.id)).map(l => [l.id, l]));
          const waiting = input.lines.map(e => current.get(e.line_id)!)
            .filter(l => l.approval_state === 'WAITING' || l.approval_state === 'REJECTED');
          if (waiting.length > 0) {
            throw new AppError(409, 'APPROVAL_REQUIRED',
              `${waiting.map(l => l.item_name).join(', ')}: approval is ${waiting.length === 1 ? 'missing or refused' : 'missing or refused for these lines'}; only approved quantities can be sent`,
              { lines: waiting.map(l => ({ line_id: l.id, item_code: l.item_code, item_name: l.item_name, approval_state: l.approval_state })) });
          }
          const over = await client.query<{ line_id: string; can_send_quantity: string; exceeds: boolean }>(
            `SELECT t.line_id::text AS line_id, p.can_send_quantity::numeric(18,6)::text AS can_send_quantity,
                    t.q::numeric > p.can_send_quantity AS exceeds
             FROM unnest($1::uuid[], $2::text[]) WITH ORDINALITY AS t(line_id, q, n)
             JOIN stock_requisition_line_progress p ON p.line_id = t.line_id ORDER BY t.n`,
            [input.lines.map(l => l.line_id), input.lines.map(l => l.quantity)],
          );
          const exceeding = over.rows.filter(r => r.exceeds);
          if (exceeding.length > 0) {
            throw new AppError(409, 'QUANTITY_EXCEEDS_OPEN', 'A line sends more than may still be sent on the demand',
              { lines: exceeding.map(r => ({ line_id: r.line_id, can_send_quantity: r.can_send_quantity })) });
          }
        },
      });
      if (!result) throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
      const requisition = await finishChange(client, auth, header, 'SEND', before,
        { sent_transfer: { id: result.id, transfer_number: result.transfer_number } });
      await emitRequisitionEvents(client, auth, before, requisition,
        { key: `send:${result.id}`, approvalOutcome: 'CLOSED', readyOutcome: 'SENT' });
      const labelled = await withTransferLabels(client, result);
      const versions = await writeLiveChanges(client, auth, { requisitions: [requisition], transfers: [labelled] });
      return { requisition: withLiveVersion(requisition, versions), transfer: withLiveVersion(labelled, versions) };
    });
  }

  async closeLines(id: string, input: RequisitionCloseLinesInput, auth: AuthContext): Promise<Requisition | null> {
    return withTransaction(this.pool, async (client) => {
      const locked = await lockDemand(client, id, auth);
      if (!locked) return null;
      const { header, before } = locked;
      if (!OPEN_STATUSES.includes(header.status)) throw statusConflict(header, 'closed');
      const lines = linesOf(before, input.lines.map(l => l.line_id));
      const open = await client.query<{ open: boolean }>(
        'SELECT q::numeric > 0 AS open FROM unnest($1::text[]) WITH ORDINALITY AS t(q, n) ORDER BY n',
        [lines.map(l => l.open_quantity)],
      );
      lines.forEach((line, i) => {
        const ref = `line ${line.line_no} (${line.item_name})`;
        if (line.closed) throw new AppError(409, 'LINE_ALREADY_CLOSED', `${ref} is already closed`);
        if (!open.rows[i]!.open) throw new AppError(409, 'NOTHING_OPEN', `${ref} has nothing open to close`);
      });
      const closureIds = input.lines.map(() => randomUUID());
      for (const [i, entry] of input.lines.entries()) {
        await client.query(
          'INSERT INTO stock_requisition_line_closure (id, stock_requisition_line_id, reason, closed_by) VALUES ($1, $2, $3, $4)',
          [closureIds[i], entry.line_id, entry.reason, auth.userId],
        );
      }
      const after = await finishChange(client, auth, header, 'CLOSE_LINES', before);
      await emitRequisitionEvents(client, auth, before, after,
        { key: `close:${closureIds[0]}`, approvalOutcome: 'CLOSED', readyOutcome: 'CLOSED' });
      return withLiveVersion(after, await writeLiveChanges(client, auth, { requisitions: [after] }));
    });
  }

  async cancel(id: string, reason: string, auth: AuthContext, anyDemand: boolean): Promise<Requisition | null> {
    return withTransaction(this.pool, async (client) => {
      const locked = await lockDemand(client, id, auth);
      if (!locked) return null;
      const { header, before } = locked;
      if (!anyDemand && header.created_by !== auth.userId) {
        throw new AppError(403, 'FORBIDDEN', 'Only the person who made this demand, or someone with "requisition.cancel", can cancel it');
      }
      if (header.status !== 'OPEN') {
        throw new AppError(409, 'REQUISITION_STATUS_CONFLICT',
          `Demand ${header.requisition_number} is ${header.status}; only a demand with nothing sent can be cancelled`);
      }
      await client.query(
        `UPDATE stock_requisition SET status = 'CANCELLED', status_reason = $2, updated_at = clock_timestamp() WHERE id = $1`,
        [header.id, reason],
      );
      const fresh = (await selectRequisitionHeader(client, header.id, auth.branchId, null, false))!;
      const after = await requisitionDetail(client, fresh);
      await appendRequisitionAudit(client, auth, 'CANCEL', before, after);
      await emitRequisitionEvents(client, auth, before, after, { key: 'cancel', approvalOutcome: 'CANCELLED', readyOutcome: 'CANCELLED' });
      return withLiveVersion(after, await writeLiveChanges(client, auth, { requisitions: [after] }));
    });
  }
}
