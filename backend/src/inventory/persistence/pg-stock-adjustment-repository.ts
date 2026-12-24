import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import type { RetryIdentity } from '../application/recipe-repository.js';
import type { StockAdjustmentRepository } from '../application/stock-adjustment-repository.js';
import { clip } from '../domain/events.js';
import { toPage, type Page } from '../domain/paging.js';
import {
  adjustmentNumber, countsAtOnce, isAdjustmentDecider, OLD_ENTRY_NAME,
  type AdjustmentAccess, type AdjustmentCreate, type AdjustmentDecisionInput, type AdjustmentDirection, type AdjustmentDocument, type AdjustmentFilters,
  type AdjustmentLineQuery, type AdjustmentLineRow, type AdjustmentListQuery, type AdjustmentReason, type AdjustmentStatus, type AdjustmentSummary,
  type ReasonCreate, type ReasonUpdate,
} from '../domain/stock-adjustment.js';
import {
  ADJUSTMENT_APPROVAL_NEEDED, ADJUSTMENT_APPROVAL_RESOLVED, adjustmentNeededFacts, adjustmentResolvedFacts,
} from '../domain/stock-adjustment-events.js';
import { readActor, type ActorRow } from './actor-row.js';
import {
  adjustmentNotFound, adjustmentScope, alreadyDecided, AT_KEY, deciderNotManager, insertAdjustment, insertDecision, LINE_JOINS, LINE_UNIT_SQL,
  LINE_VALUE_SQL, lockAdjustment, postAdjustment, readDocument, readDocuments, runAdjustment, seedReasons, STATUS_SQL,
} from './stock-adjustment.js';
import { readerFor } from './transaction.js';

type Db = Pick<PoolClient, 'query'>;

const REASON_SELECT = `
  SELECT r.id, r.name, r.direction, r.note_required, r.active, r.sort_order, r.seed_code IS NOT NULL AS seeded,
         r.seed_code IS DISTINCT FROM 'OTHER' AS can_close,
         (SELECT count(*)::int FROM stock_adjustment_line l WHERE l.reason_id = r.id) AS used_count
  FROM stock_adjustment_reason r`;

/**
 * Every adjustment line of the branch as one row set `rows`: the lines of documents, and the ledger ADJUSTMENT rows
 * written before 4.6 (no posting, not a stock count's; D-8) as POSTED rows without a document.
 * $1 branch, $2 location, $3 kitchen set, $4 / $5 dates (the document's business date; an old row's day in
 * Asia/Karachi), $6 status, $7 reason (old rows have none), $8 item.
 */
const ROWS_CTE = `
  WITH rows AS (
    SELECT l.id, a.created_at AS row_at, a.id AS sort_id, l.line_no::int AS line_no, a.business_date, a.id AS adjustment_id,
           a.adjustment_number::text AS adjustment_number, ${STATUS_SQL} AS status, a.location_id, sl.name AS location_name, l.item_id, im.item_code,
           im.item_name, ${LINE_UNIT_SQL} AS unit, bu.name AS base_unit, l.direction, l.quantity, l.quantity_base, l.reason_id, r.name AS reason_name,
           NULL::text AS reason_text, l.note, ${LINE_VALUE_SQL} AS value, p.line_id IS NULL AS value_estimated, p.balance_after
    FROM stock_adjustment_line l
    JOIN stock_adjustment a ON a.id = l.adjustment_id
    JOIN stock_location sl ON sl.id = a.location_id
    LEFT JOIN stock_adjustment_decision d ON d.adjustment_id = a.id
    ${LINE_JOINS}
    WHERE a.branch_id = $1 AND ($2::uuid IS NULL OR a.location_id = $2) AND ($3::uuid[] IS NULL OR a.location_id = ANY($3::uuid[]))
      AND ($4::date IS NULL OR a.business_date >= $4) AND ($5::date IS NULL OR a.business_date <= $5)
      AND ($6::text IS NULL OR ${STATUS_SQL} = $6) AND ($7::uuid IS NULL OR l.reason_id = $7) AND ($8::uuid IS NULL OR l.item_id = $8)
    UNION ALL
    SELECT sm.id, sm.created_at, sm.id, 0, (sm.created_at AT TIME ZONE 'Asia/Karachi')::date, NULL, NULL, 'POSTED', sm.location_id, sl.name, sm.item_id,
           im.item_code, im.item_name, bu.name, bu.name, CASE WHEN sm.quantity_delta < 0 THEN 'DOWN' ELSE 'UP' END, abs(sm.quantity_delta),
           abs(sm.quantity_delta), NULL, NULL, sm.reason, NULL, NULL, false, NULL
    FROM stock_movement sm
    JOIN stock_location sl ON sl.id = sm.location_id
    JOIN item_master im ON im.id = sm.item_id
    JOIN uom_master bu ON bu.id = im.base_uom_id
    WHERE sl.branch_id = $1 AND sm.movement_type = 'ADJUSTMENT' AND btrim(sm.reason) NOT ILIKE 'stock count cnt-%'
      AND NOT EXISTS (SELECT 1 FROM stock_adjustment_posting op WHERE op.stock_movement_id = sm.id)
      AND ($2::uuid IS NULL OR sm.location_id = $2) AND ($3::uuid[] IS NULL OR sm.location_id = ANY($3::uuid[]))
      AND ($4::date IS NULL OR (sm.created_at AT TIME ZONE 'Asia/Karachi')::date >= $4)
      AND ($5::date IS NULL OR (sm.created_at AT TIME ZONE 'Asia/Karachi')::date <= $5)
      AND ($6::text IS NULL OR $6 = 'POSTED') AND $7::uuid IS NULL AND ($8::uuid IS NULL OR sm.item_id = $8)
  )`;

const rowParams = (branchId: string, filters: AdjustmentFilters, scope: string[] | null, dates: { from: string | null; to: string | null },
  status: AdjustmentStatus | null) => [branchId, filters.location_id ?? null, scope, dates.from, dates.to, status, filters.reason_id ?? null,
  filters.item_id ?? null];

interface LineDbRow {
  id: string; row_at: Date; at_key: string; sort_id: string; line_no: number; business_date: string; adjustment_id: string | null;
  adjustment_number: string | null; status: AdjustmentStatus; location_id: string; location_name: string; item_id: string; item_code: string;
  item_name: string; unit: string; base_unit: string; direction: AdjustmentDirection; quantity: string; quantity_base: string; reason_id: string | null;
  reason_name: string | null; reason_text: string | null; note: string | null; value: string | null; value_estimated: boolean;
  balance_after: string | null;
}

/**
 * Stock adjustment on PostgreSQL (contract 4 "Write order"). Create: retry identity -> the caller's row FOR SHARE ->
 * the document (stock-adjustment.ts) -> at once: the approval; else the notification. Decide: retry identity -> the
 * document of the branch -> its lock -> decided already? -> the caller's row FOR SHARE -> approval or rejection ->
 * the resolve event. A failed approval rolls back and leaves the document PENDING (D-3).
 */
export class PgStockAdjustmentRepository implements StockAdjustmentRepository {
  constructor(private readonly pool: Pool) {}

  /* ---------- reasons ---------- */

  async listReasons(includeClosed: boolean, auth: AuthContext): Promise<AdjustmentReason[]> {
    const db = readerFor(this.pool);
    await seedReasons(db, auth.branchId);
    return (await db.query<AdjustmentReason>(
      `${REASON_SELECT} WHERE r.branch_id = $1 AND ($2::boolean OR r.active) ORDER BY r.sort_order, lower(r.name), r.id`, [auth.branchId, includeClosed],
    )).rows;
  }

  private async reason(db: Db, id: string): Promise<AdjustmentReason> {
    return (await db.query<AdjustmentReason>(`${REASON_SELECT} WHERE r.id = $1`, [id])).rows[0]!;
  }

  createReason(input: ReasonCreate, auth: AuthContext): Promise<AdjustmentReason> {
    return runAdjustment(this.pool, async client => {
      const actor = await readActor(client, auth, { lock: true });
      await seedReasons(client, auth.branchId);
      const id = randomUUID();
      await client.query(
        'INSERT INTO stock_adjustment_reason (id, branch_id, name, direction, note_required, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
        [id, auth.branchId, input.name, input.direction, input.note_required ?? false, actor.id],
      );
      return this.reason(client, id);
    });
  }

  updateReason(id: string, input: ReasonUpdate, auth: AuthContext): Promise<AdjustmentReason | null> {
    return runAdjustment(this.pool, async client => {
      const actor = await readActor(client, auth, { lock: true });
      // The row lock orders this change against a first use in flight (a line locks its reason FOR SHARE).
      const found = (await client.query<{ branch_id: string; seed_code: string | null }>(
        'SELECT branch_id, seed_code FROM stock_adjustment_reason WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!found || found.branch_id !== auth.branchId) return null;
      // "Doosri wajah" stays open: the old POST /stock/adjustments writes every adjustment with it (contract 5).
      if (found.seed_code === 'OTHER' && input.active === false) {
        throw new AppError(409, 'ADJUSTMENT_REASON_OTHER_FIXED', '"Doosri wajah" cannot be closed; it stays for both directions with a note');
      }
      await client.query(
        `UPDATE stock_adjustment_reason
         SET name = COALESCE($2, name), direction = COALESCE($3, direction), note_required = COALESCE($4, note_required), active = COALESCE($5, active),
             sort_order = COALESCE($6, sort_order), updated_by = $7
         WHERE id = $1`,
        [id, input.name ?? null, input.direction ?? null, input.note_required ?? null, input.active ?? null, input.sort_order ?? null, actor.id],
      );
      return this.reason(client, id);
    });
  }

  /* ---------- writes ---------- */

  create(input: AdjustmentCreate, retry: RetryIdentity, auth: AuthContext, access: AdjustmentAccess) {
    return runAdjustment(this.pool, async client => {
      // (1) Retry identity: same key and body -> the stored document as it is now; another body -> 409.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`stock-adjustment-key:${auth.branchId}:${auth.userId}:${retry.key}`]);
      const prior = (await client.query<{ id: string; request_hash: string }>(
        'SELECT id, request_hash FROM stock_adjustment WHERE branch_id = $1 AND created_by = $2 AND request_key = $3', [auth.branchId, auth.userId, retry.key],
      )).rows[0];
      if (prior) {
        assertSameRequest(prior.request_hash, retry.hash, 'This Idempotency-Key was already used with a different stock adjustment');
        const actor = await readActor(client, auth, { lock: false });
        return { row: (await readDocument(client, prior.id, auth, actor, access))!, replay: true };
      }
      // (2) The caller's row, then the document.
      const actor = await readActor(client, auth, { lock: true });
      const id = await insertAdjustment(client, auth, actor, input, retry);
      // (3) Contract 1.3: an Owner / Manager holding stock.adjust counts at once (no notification); else the approvers are told.
      if (countsAtOnce(actor.role, access.holdsAdjust)) {
        await lockAdjustment(client, id);
        await postAdjustment(client, auth, actor, id, null);
      } else {
        const header = (await client.query<{ adjustment_number: string; location_id: string; location_name: string; line_count: number }>(
          `SELECT a.adjustment_number::text AS adjustment_number, a.location_id, sl.name AS location_name, a.line_count::int AS line_count
           FROM stock_adjustment a JOIN stock_location sl ON sl.id = a.location_id WHERE a.id = $1`, [id],
        )).rows[0]!;
        const facts = adjustmentNeededFacts.parse({
          adjustment_id: id, adjustment_number: adjustmentNumber(header.adjustment_number), location_name: clip(header.location_name),
          line_count: header.line_count, written_by_name: clip(actor.display_name),
        });
        await appendOutboxEvent(client, {
          eventType: ADJUSTMENT_APPROVAL_NEEDED, branchId: auth.branchId, entityType: 'STOCK_ADJUSTMENT', entityId: id, locationId: header.location_id,
          facts, dedupeKey: `${ADJUSTMENT_APPROVAL_NEEDED}:${id}`, actorId: actor.id,
        });
      }
      return { row: (await readDocument(client, id, auth, actor, access))!, replay: false };
    });
  }

  decide(id: string, input: AdjustmentDecisionInput, retry: RetryIdentity, auth: AuthContext, access: AdjustmentAccess) {
    return runAdjustment(this.pool, async client => {
      // (1) Retry identity: this caller's decision under this key -> the stored result; another body or document -> 409.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
        [`stock-adjustment-decide-key:${auth.branchId}:${auth.userId}:${retry.key}`]);
      const prior = (await client.query<{ adjustment_id: string; request_hash: string }>(
        'SELECT adjustment_id, request_hash FROM stock_adjustment_decision WHERE branch_id = $1 AND decided_by = $2 AND request_key = $3',
        [auth.branchId, auth.userId, retry.key],
      )).rows[0];
      if (prior) {
        assertSameRequest(prior.request_hash, retry.hash);
        const actor = await readActor(client, auth, { lock: false });
        return { row: (await readDocument(client, prior.adjustment_id, auth, actor, access))!, replay: true };
      }
      // (2) The document of the caller's branch, its lock, and whether it is still waiting.
      const found = (await client.query<{ branch_id: string; location_id: string }>(
        'SELECT branch_id, location_id FROM stock_adjustment WHERE id = $1', [id])).rows[0];
      if (!found || found.branch_id !== auth.branchId) throw adjustmentNotFound();
      await lockAdjustment(client, id);
      const decided = (await client.query('SELECT 1 FROM stock_adjustment_decision WHERE adjustment_id = $1', [id])).rows[0];
      if (decided) {
        const actor = await readActor(client, auth, { lock: false });
        throw alreadyDecided((await readDocument(client, id, auth, actor, access)) ?? undefined);
      }
      // (3) The caller's row: only an Owner or Manager decides (PKQ-192, D-4), whatever permission he holds.
      const actor = await readActor(client, auth, { lock: true });
      if (input.decision === 'APPROVED') {
        await postAdjustment(client, auth, actor, id, retry);
      } else {
        if (!isAdjustmentDecider(actor.role)) throw deciderNotManager();
        await insertDecision(client, auth, actor, id, 'REJECTED', input.reason, retry);
      }
      const at = (await client.query<{ decided_at: Date }>('SELECT decided_at FROM stock_adjustment_decision WHERE adjustment_id = $1', [id])).rows[0]!.decided_at;
      const facts = adjustmentResolvedFacts.parse({ adjustment_id: id, outcome: input.decision, by_name: clip(actor.display_name), at: at.toISOString() });
      await appendOutboxEvent(client, {
        eventType: ADJUSTMENT_APPROVAL_RESOLVED, branchId: auth.branchId, entityType: 'STOCK_ADJUSTMENT', entityId: id, locationId: found.location_id,
        facts, dedupeKey: `${ADJUSTMENT_APPROVAL_RESOLVED}:${id}`, actorId: actor.id,
      });
      return { row: (await readDocument(client, id, auth, actor, access))!, replay: false };
    });
  }

  /* ---------- reads ---------- */

  private async reader(auth: AuthContext): Promise<{ db: Db; actor: ActorRow; scope: string[] | null }> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    return { db, actor, scope: await adjustmentScope(db, auth, actor) };
  }

  async list(query: AdjustmentListQuery, auth: AuthContext, access: AdjustmentAccess): Promise<Page<AdjustmentDocument>> {
    const { db, actor, scope } = await this.reader(auth);
    const { limit, cursor, ...filters } = query;
    const rows = await readDocuments(db, auth.branchId, { filters, scope, cursor, limit: limit + 1 }, actor, access);
    return toPage(rows, limit, entry => entry.key, entry => entry.row);
  }

  async get(id: string, auth: AuthContext, access: AdjustmentAccess): Promise<AdjustmentDocument | null> {
    const { db, actor } = await this.reader(auth);
    return readDocument(db, id, auth, actor, access);
  }

  async listLines(query: AdjustmentLineQuery, auth: AuthContext, access: AdjustmentAccess): Promise<Page<AdjustmentLineRow>> {
    const { db, scope } = await this.reader(auth);
    if (scope !== null && scope.length === 0) return { rows: [], next_cursor: null };
    const { limit, cursor, ...filters } = query;
    const rows = (await db.query<LineDbRow>(
      `${ROWS_CTE}
       SELECT id, row_at, ${AT_KEY('row_at')} AS at_key, sort_id, line_no, business_date::text AS business_date, adjustment_id, adjustment_number, status,
              location_id, location_name, item_id, item_code, item_name, unit, base_unit, direction, trim_scale(quantity)::text AS quantity,
              trim_scale(quantity_base)::text AS quantity_base, reason_id, reason_name, reason_text, note, value::numeric(14,2)::text AS value,
              value_estimated, trim_scale(balance_after)::text AS balance_after
       FROM rows
       WHERE $9::timestamptz IS NULL OR (row_at, sort_id) < ($9::timestamptz, $10::uuid) OR ((row_at, sort_id) = ($9::timestamptz, $10::uuid) AND line_no > $11::int)
       ORDER BY row_at DESC, sort_id DESC, line_no
       LIMIT $12`,
      [...rowParams(auth.branchId, filters, scope, { from: filters.date_from ?? null, to: filters.date_to ?? null }, filters.status ?? null),
        cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, limit + 1],
    )).rows;
    return toPage(rows, limit, row => [row.at_key, row.sort_id, row.line_no], (row): AdjustmentLineRow => ({
      id: row.id, at: row.row_at.toISOString(), business_date: row.business_date,
      document: row.adjustment_id === null ? null
        : { id: row.adjustment_id, number: adjustmentNumber(row.adjustment_number!), status: row.status, line_no: row.line_no },
      location: { id: row.location_id, name: row.location_name }, item: { id: row.item_id, code: row.item_code, name: row.item_name },
      unit: row.unit, base_unit: row.base_unit, direction: row.direction, quantity: row.quantity, quantity_base: row.quantity_base,
      reason: row.reason_id === null ? null : { id: row.reason_id, name: row.reason_name! }, reason_text: row.reason_text, note: row.note,
      ...(access.canSeeCost ? { value: row.value, value_estimated: row.value_estimated } : {}),
      ...(access.canSeeStock && row.adjustment_id !== null && row.status === 'POSTED' ? { balance_after: row.balance_after } : {}),
    }));
  }

  async summary(filters: AdjustmentFilters, auth: AuthContext, access: AdjustmentAccess): Promise<AdjustmentSummary> {
    const { db, scope } = await this.reader(auth);
    const side = (lines = 0, value: string | null = null) => ({ lines, ...(access.canSeeCost ? { value } : {}) });
    if (scope !== null && scope.length === 0) return { pending_count: 0, period: null, month: { down: side(), up: side() }, by_reason: [] };
    // The page's filters decide all three cards and the rows (one rule): location, reason, item and the dates; without
    // dates the period is the current month (Asia/Karachi) and "waiting" counts every waiting document. The status
    // filter applies too: "waiting" is of PENDING documents (0 under another status), the down / up figures and the
    // rows are of POSTED lines (none under another status). All date arithmetic in PostgreSQL.
    const bounds = (await db.query<{ d_from: string; d_to: string; prev_from: string; prev_to: string; lo: string }>(
      `WITH t AS (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS today),
            r AS (SELECT COALESCE($1::date, date_trunc('month', COALESCE($2::date, today))::date) AS d_from,
                         COALESCE($2::date, greatest(today, $1::date)) AS d_to FROM t),
            p AS (SELECT r.*, (date_trunc('month', d_from) - interval '1 month')::date AS prev_from, (date_trunc('month', d_from) - interval '1 day')::date AS prev_to FROM r)
       SELECT d_from::text, d_to::text, prev_from::text, prev_to::text, least(prev_from, d_from)::text AS lo FROM p`,
      [filters.date_from ?? null, filters.date_to ?? null],
    )).rows[0]!;
    const counted = filters.status === undefined || filters.status === 'POSTED';
    const waiting = filters.status === undefined || filters.status === 'PENDING';
    const params = rowParams(auth.branchId, filters, scope, { from: bounds.lo, to: bounds.d_to }, 'POSTED');
    const pending = !waiting ? 0 : (await db.query<{ n: number }>(
      `${ROWS_CTE} SELECT count(DISTINCT adjustment_id)::int AS n FROM rows`,
      rowParams(auth.branchId, filters, scope, { from: filters.date_from ?? null, to: filters.date_to ?? null }, 'PENDING'),
    )).rows[0]!.n;
    const month = !counted ? [] : (await db.query<{ direction: AdjustmentDirection; lines: number; value: string | null }>(
      `${ROWS_CTE}
       SELECT direction, count(*)::int AS lines, sum(value)::numeric(14,2)::text AS value FROM rows
       WHERE business_date BETWEEN $9::date AND $10::date GROUP BY direction`,
      [...params, bounds.d_from, bounds.d_to],
    )).rows;
    const byReason = !counted ? [] : (await db.query<{ reason_id: string | null; name: string; direction: AdjustmentDirection; lines: number;
      quantity_by_unit: { unit: string; quantity: string }[]; value: string | null; previous_month_value: string | null }>(
      `${ROWS_CTE},
       g AS (
         SELECT reason_id, COALESCE(reason_name, $13::text) AS name, direction, base_unit,
                count(*) FILTER (WHERE business_date BETWEEN $9::date AND $10::date) AS lines,
                sum(quantity_base) FILTER (WHERE business_date BETWEEN $9::date AND $10::date) AS quantity,
                sum(value) FILTER (WHERE business_date BETWEEN $9::date AND $10::date) AS value,
                sum(value) FILTER (WHERE business_date BETWEEN $11::date AND $12::date) AS previous
         FROM rows GROUP BY reason_id, COALESCE(reason_name, $13::text), direction, base_unit)
       SELECT reason_id, name, direction, sum(lines)::int AS lines,
              COALESCE(jsonb_agg(jsonb_build_object('unit', base_unit, 'quantity', trim_scale(quantity)::text) ORDER BY base_unit) FILTER (WHERE lines > 0),
                       '[]'::jsonb) AS quantity_by_unit,
              sum(value)::numeric(14,2)::text AS value, sum(previous)::numeric(14,2)::text AS previous_month_value
       FROM g GROUP BY reason_id, name, direction HAVING sum(lines) > 0
       ORDER BY direction, reason_id IS NULL, lower(name), reason_id`,
      [...params, bounds.d_from, bounds.d_to, bounds.prev_from, bounds.prev_to, OLD_ENTRY_NAME],
    )).rows;
    const monthSide = (direction: AdjustmentDirection) => {
      const row = month.find(entry => entry.direction === direction);
      return side(row?.lines ?? 0, row?.value ?? null);
    };
    return {
      pending_count: pending,
      period: { date_from: bounds.d_from, date_to: bounds.d_to },
      month: { down: monthSide('DOWN'), up: monthSide('UP') },
      by_reason: byReason.map(row => ({
        reason_id: row.reason_id, name: row.name, direction: row.direction, lines: row.lines, quantity_by_unit: row.quantity_by_unit,
        ...(access.canSeeCost ? { value: row.value, previous_month_value: row.previous_month_value } : {}),
      })),
    };
  }
}
