import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { fieldOf } from '../../platform/pg-errors.js';
import type { StockCountRepository } from '../application/stock-count-repository.js';
import type { ReasonCreate, ReasonUpdate } from '../domain/stock-adjustment.js';
import {
  COUNT_REASON_PREFIX,
  type ClosingDay, type CountLineReasonInput, type CountReason, type DailyListItem, type DailyListUpdate,
  type PendingTransferIn, type StockCountEntriesInput, type StockCountFinaliseInput, type StockCountLineRecord,
  type StockCountListQuery, type StockCountMovementSince, type StockCountRecord, type StockCountSendBackInput,
  type StockCountStartInput, type StockCountSummary,
} from '../domain/stock-count.js';
import { readActor } from './actor-row.js';
import { readClosingDay } from './closing-day-read.js';
import {
  APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE, APPROVAL_ITEM_KITCHEN_STOCK_UP_ROLES,
  type StockMovement,
} from '../domain/stock.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { appendStockMovementAudit } from './stock-audit.js';
import { appendStockCountAudit, type StockCountAuditAction } from './stock-count-audit.js';
import { readerFor, withTransaction } from './transaction.js';
import { emitCountReviewResolved, emitCountSubmitted } from './outbox-events.js';
import { lockStockPair } from './pair-lock.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { withLiveVersion, writeLiveChanges } from './live-changes.js';

type Queryable = Pick<PoolClient, 'query'>;

interface HeaderRow {
  id: string; count_number: string; branch_id: string; location_id: string; location_name: string;
  scope: StockCountRecord['scope']; status: StockCountRecord['status']; round: number;
  count_type: StockCountRecord['count_type']; business_date: string | null; status_reason: string | null;
  recount_reason: string | null; note: string | null; started_by: string; started_by_name: string | null;
  submitted_by: string | null; submitted_by_name: string | null; submitted_at: Date | null;
  finalised_by: string | null; finalised_by_name: string | null; finalised_at: Date | null; created_at: Date; updated_at: Date; live_version: string;
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

const statusConflict = (header: HeaderRow, action: string) => new AppError(409, 'COUNT_STATUS_CONFLICT',
  `Stock count ${header.count_number} is ${header.status} and cannot be ${action}`);

const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';
const RAISED = 'P0001';
const violates = (error: unknown, constraint: string) => fieldOf(error, 'code') === UNIQUE_VIOLATION && fieldOf(error, 'constraint') === constraint;
const isOpenCountViolation = (error: unknown) => violates(error, 'stock_count_one_open_per_location');

const reasonNotFound = () => new AppError(404, 'COUNT_REASON_NOT_FOUND', 'Count-difference reason not found');
const otherFixed = () => new AppError(409, 'COUNT_REASON_OTHER_FIXED', '"Doosri wajah" stays open, for both directions, with a note');

/**
 * Mahir 4.7 (migration 202612310620): the guards' message prefixes as the API's errors; the raw text is never sent.
 * The service and repository check first, so these answer only a race or a caller that skipped a check.
 */
const COUNT_GUARD_ERRORS: Readonly<Record<string, () => AppError>> = {
  COUNT_DATE_NOT_ALLOWED: () => new AppError(400, 'COUNT_DATE_NOT_ALLOWED',
    "A surprise count is for today; a daily count for today, or for yesterday until 12:00 today"),
  COUNT_NOT_YOUR_KITCHEN: () => new AppError(404, 'COUNT_NOT_FOUND', 'Stock count not found'),
  COUNT_STATUS_CONFLICT: () => new AppError(409, 'COUNT_STATUS_CONFLICT', 'Reasons are chosen while the count is submitted'),
  COUNT_REASON_NO_DIFFERENCE: () => new AppError(409, 'COUNT_REASON_NO_DIFFERENCE', 'A reason is chosen only for a line with a difference'),
  COUNT_REASON_CLOSED: () => new AppError(409, 'COUNT_REASON_CLOSED', 'This reason is closed; choose another'),
  COUNT_REASON_DIRECTION: () => new AppError(409, 'COUNT_REASON_DIRECTION', 'This reason is not for this direction of difference'),
  COUNT_REASON_NOTE_REQUIRED: () => new AppError(400, 'COUNT_REASON_NOTE_REQUIRED', 'This reason needs a note'),
  COUNT_REASON_REQUIRED: () => new AppError(409, 'COUNT_REASON_REQUIRED', 'Every line with a difference needs a reason before the count is posted'),
  COUNT_REASON_OWNER_ONLY: () => new AppError(403, 'FORBIDDEN', 'Only an Owner changes the count-difference reasons'),
  COUNT_REASON_IN_USE: () => new AppError(409, 'COUNT_REASON_IN_USE',
    'A count already uses this reason: its name, direction and note rule stay; close it and add a new one'),
  COUNT_LIST_OWNER_MANAGER_ONLY: () => new AppError(403, 'COUNT_LIST_OWNER_MANAGER_ONLY', 'Only an Owner or a Manager keeps the daily count list'),
  LOCATION_INACTIVE: () => new AppError(409, 'LOCATION_INACTIVE', 'This location is switched off'),
  ITEM_INACTIVE: () => new AppError(409, 'ITEM_INACTIVE', 'Only an active item is put on a daily count list'),
};

export function mapCountGuard(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const code = fieldOf(error, 'code');
  const constraint = fieldOf(error, 'constraint') ?? '';
  if (code === UNIQUE_VIOLATION && constraint === 'stock_count_reason_name_unique') {
    return new AppError(409, 'COUNT_REASON_NAME_TAKEN', 'This branch already has a count-difference reason with this name');
  }
  if (code === CHECK_VIOLATION && constraint === 'stock_count_reason_other_fixed') return otherFixed();
  if (code !== RAISED) return error;
  const message = fieldOf(error, 'message') ?? '';
  if (message.startsWith("A count-difference reason of the count's branch")) return reasonNotFound();
  const prefix = /^([A-Z_]+):/.exec(message)?.[1];
  return prefix !== undefined && Object.hasOwn(COUNT_GUARD_ERRORS, prefix) ? COUNT_GUARD_ERRORS[prefix]!() : error;
}


async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapCountGuard(error);
  }
}

/** Branch- and kitchen-scoped header; optionally row-locked (always the first lock of a count write, design 1.6). */
async function selectHeader(db: Queryable, id: string, auth: AuthContext, scope: string[] | null, lock: boolean): Promise<HeaderRow | null> {
  const result = await db.query<HeaderRow>(
    `SELECT sc.id, sc.count_number, sl.branch_id, sc.location_id, sl.name AS location_name, sc.scope, sc.status, sc.round,
            sc.count_type, to_char(sc.business_date, 'YYYY-MM-DD') AS business_date, sc.status_reason, sc.recount_reason, sc.note, sc.started_by, us.display_name AS started_by_name,
            sc.submitted_by, ub.display_name AS submitted_by_name, sc.submitted_at,
            sc.finalised_by, uf.display_name AS finalised_by_name, sc.finalised_at, sc.created_at, sc.updated_at,
            sc.live_version::text AS live_version
     FROM stock_count sc
     JOIN stock_location sl ON sl.id = sc.location_id
     LEFT JOIN app_user us ON us.id::text = sc.started_by
     LEFT JOIN app_user ub ON ub.id::text = sc.submitted_by
     LEFT JOIN app_user uf ON uf.id::text = sc.finalised_by
     WHERE sc.id = $1 AND sl.branch_id = $2 AND ($3::uuid[] IS NULL OR sc.location_id = ANY($3::uuid[]))${lock ? ' FOR UPDATE OF sc' : ''}`,
    [id, auth.branchId, scope],
  );
  return result.rows[0] ?? null;
}

type LineRow = Omit<StockCountLineRecord, 'counted_at' | 'result' | 'reason'> & {
  counted_at: Date | null; r_book_at_finalise: string | null; r_difference: string | null; r_adjustment: string | null; r_created_at: Date | null;
  reason_id: string | null; reason_name: string | null; reason_note: string | null;
};

/**
 * Lines with every figure the finaliser sees (design 3.5 / 5.3). While the
 * count is open, "book now" is the live balance. For a FINALISED count the
 * figures are those at finalise (from the result), so they do not drift.
 */
async function loadLines(db: Queryable, header: HeaderRow): Promise<StockCountLineRecord[]> {
  const result = await db.query<LineRow>(
    `SELECT l.id, l.line_no, l.item_id, im.item_code, im.item_name, um.name AS base_uom,
            l.counted_quantity::text AS counted_quantity, l.counted_at, l.counted_by, u.display_name AS counted_by_name,
            l.note, l.recount_round, l.book_at_count::text AS book_at_count,
            (CASE WHEN r.id IS NOT NULL THEN r.book_at_finalise ELSE COALESCE(b.balance, 0) END)::text AS book_now,
            (CASE WHEN l.counted_quantity IS NULL THEN NULL
                  WHEN r.id IS NOT NULL THEN r.book_at_finalise - r.book_at_count
                  ELSE COALESCE(ms.moved, 0) END)::text AS moved_since_count,
            CASE WHEN l.counted_quantity IS NULL OR r.id IS NOT NULL THEN NULL ELSE COALESCE(ms.n, 0)::int END AS movements_since_count,
            (l.counted_quantity - l.book_at_count)::text AS difference_quantity,
            (CASE WHEN r.id IS NOT NULL THEN r.book_at_finalise + r.difference_quantity
                  ELSE COALESCE(b.balance, 0) + l.counted_quantity - l.book_at_count END)::text AS balance_after_finalise,
            COALESCE(r.id IS NULL AND l.counted_quantity - l.book_at_count < 0
                     AND COALESCE(b.balance, 0) + l.counted_quantity - l.book_at_count < 0, false) AS adjustment_blocked,
            CASE WHEN $3 IN ('COUNTING', 'SUBMITTED') THEN COALESCE(p.n, 0)::int ELSE 0 END AS incoming_transfers_pending,
            r.book_at_finalise::text AS r_book_at_finalise, r.difference_quantity::text AS r_difference,
            r.adjustment_movement_id AS r_adjustment, r.created_at AS r_created_at,
            rs.id AS reason_id, rs.name AS reason_name, CASE WHEN r.id IS NOT NULL THEN r.reason_note ELSE lr.note END AS reason_note,
            (CASE WHEN r.id IS NOT NULL THEN r.unit_cost WHEN $3 IN ('COUNTING', 'SUBMITTED') THEN COALESCE(ic.avg_cost, im.default_price) END)::text AS unit_cost,
            (CASE WHEN r.id IS NOT NULL THEN r.difference_value
                  WHEN $3 IN ('COUNTING', 'SUBMITTED') THEN round((l.counted_quantity - l.book_at_count) * COALESCE(ic.avg_cost, im.default_price), 2)
             END)::text AS difference_value,
            (r.id IS NULL AND $3 IN ('COUNTING', 'SUBMITTED') AND l.counted_quantity IS NOT NULL) AS value_estimated,
            COALESCE(l.ledger_seq_at_count IS NOT NULL AND EXISTS (
              SELECT 1 FROM stock_movement am JOIN stock_adjustment_posting ap ON ap.stock_movement_id = am.id
              WHERE am.item_id = l.item_id AND am.location_id = $2 AND am.ledger_seq > l.ledger_seq_at_count
                AND ($4::timestamptz IS NULL OR am.created_at <= $4::timestamptz)), false) AS adjusted_since_count
     FROM stock_count_line l
     JOIN item_master im ON im.id = l.item_id
     JOIN uom_master um ON um.id = im.base_uom_id
     LEFT JOIN app_user u ON u.id::text = l.counted_by
     LEFT JOIN stock_count_result r ON r.stock_count_line_id = l.id
     LEFT JOIN stock_count_line_reason lr ON lr.line_id = l.id
     LEFT JOIN stock_count_reason rs ON rs.id = CASE WHEN r.id IS NOT NULL THEN r.reason_id ELSE lr.reason_id END
     LEFT JOIN item_cost ic ON ic.item_id = l.item_id
     LEFT JOIN LATERAL (SELECT sum(quantity_delta) AS balance FROM stock_movement
                        WHERE item_id = l.item_id AND location_id = $2) b ON true
     LEFT JOIN LATERAL (SELECT sum(quantity_delta) AS moved, count(*) AS n FROM stock_movement
                        WHERE item_id = l.item_id AND location_id = $2 AND ledger_seq > l.ledger_seq_at_count) ms ON true
     LEFT JOIN LATERAL (SELECT count(DISTINCT t.id) AS n FROM stock_transfer t
                        JOIN stock_transfer_line tl ON tl.stock_transfer_id = t.id
                        WHERE t.status = 'SENT' AND t.to_location_id = $2 AND tl.item_id = l.item_id) p ON true
     WHERE l.stock_count_id = $1
     ORDER BY l.line_no`,
    [header.id, header.location_id, header.status, header.finalised_at],
  );
  return result.rows.map(({ counted_at, r_book_at_finalise, r_difference, r_adjustment, r_created_at, reason_id, reason_name, reason_note, ...line }) => ({
    ...line,
    counted_at: iso(counted_at),
    reason: reason_id === null ? null : { id: reason_id, name: reason_name!, note: reason_note },
    result: r_created_at === null ? null : {
      book_at_finalise: r_book_at_finalise!, difference_quantity: r_difference!, adjustment_movement_id: r_adjustment,
      created_at: r_created_at.toISOString(),
    },
  }));
}

async function record(db: Queryable, header: HeaderRow): Promise<StockCountRecord> {
  return {
    ...header,
    submitted_at: iso(header.submitted_at), finalised_at: iso(header.finalised_at),
    created_at: header.created_at.toISOString(), updated_at: header.updated_at.toISOString(),
    lines: await loadLines(db, header),
  };
}

/** Raw stored line values (book values included) for the audit trail. */
async function rawLines(db: Queryable, countId: string, lineIds: string[] | null = null) {
  const result = await db.query(
    `SELECT id, line_no, item_id, counted_quantity::text AS counted_quantity, book_at_count::text AS book_at_count,
            ledger_seq_at_count::text AS ledger_seq_at_count, counted_at, counted_by, note, recount_round
     FROM stock_count_line WHERE stock_count_id = $1 AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[])) ORDER BY line_no`,
    [countId, lineIds],
  );
  return result.rows;
}

async function snapshot(db: Queryable, header: HeaderRow, lineIds: string[] | null = null) {
  const { started_by_name: _a, submitted_by_name: _b, finalised_by_name: _c, ...stored } = header;
  void _a; void _b; void _c;
  return { ...stored, lines: await rawLines(db, header.id, lineIds) };
}

async function refreshed(client: PoolClient, id: string, auth: AuthContext): Promise<HeaderRow> {
  const header = await selectHeader(client, id, auth, null, false);
  if (!header) throw new Error('Stock count disappeared inside its own transaction');
  return header;
}

async function audit(client: PoolClient, auth: AuthContext, action: StockCountAuditAction, countId: string, before: unknown, after: unknown) {
  await appendStockCountAudit(client, auth, action, countId, before, after);
}

interface ItemRow { id: string; branch_id: string; active: boolean; item_name: string; has_stock: boolean }

/** Items FOR SHARE in id order (after the location, design 1.6), with "has a ledger entry at the location". */
async function lockItems(client: PoolClient, itemIds: string[], locationId: string): Promise<ItemRow[]> {
  const result = await client.query<ItemRow>(
    `SELECT im.id, im.branch_id, im.active, im.item_name,
            EXISTS (SELECT 1 FROM stock_movement sm WHERE sm.item_id = im.id AND sm.location_id = $2) AS has_stock
     FROM item_master im WHERE im.id = ANY($1::uuid[]) ORDER BY im.id FOR SHARE OF im`,
    [[...itemIds].sort(), locationId],
  );
  return result.rows;
}

/**
 * Checks chosen items: all in the branch (404 otherwise), active, and with a
 * ledger entry at the location. Returns them ordered by name for the sheet.
 */
function checkChosenItems(rows: ItemRow[], itemIds: string[], auth: AuthContext): ItemRow[] {
  const byId = new Map(rows.map(r => [r.id, r]));
  if (itemIds.some(id => byId.get(id)?.branch_id !== auth.branchId)) {
    throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
  }
  const inactive = rows.filter(r => !r.active);
  if (inactive.length > 0) {
    throw new AppError(409, 'ITEM_INACTIVE', `Inactive items cannot be counted: ${inactive.map(r => r.item_name).join(', ')}`,
      { item_ids: inactive.map(r => r.id) });
  }
  const noStock = rows.filter(r => !r.has_stock);
  if (noStock.length > 0) {
    throw new AppError(409, 'NO_STOCK_RECORD',
      `Enter opening stock for these items at this location first: ${noStock.map(r => r.item_name).join(', ')}`,
      { items: noStock.map(r => ({ item_id: r.id, item_name: r.item_name })) });
  }
  return [...rows].sort((a, b) => a.item_name.localeCompare(b.item_name) || (a.id < b.id ? -1 : 1));
}

async function insertLines(client: PoolClient, countId: string, firstLineNo: number, itemIds: string[]): Promise<void> {
  await client.query(
    `INSERT INTO stock_count_line (id, stock_count_id, line_no, item_id)
     SELECT gen_random_uuid(), $1, $2 + n - 1, item_id FROM unnest($3::uuid[]) WITH ORDINALITY AS t(item_id, n)`,
    [countId, firstLineNo, itemIds],
  );
}

async function lockLocation(client: PoolClient, locationId: string) {
  const result = await client.query<{ id: string; branch_id: string; active: boolean }>(
    'SELECT id, branch_id, active FROM stock_location WHERE id = $1 FOR SHARE', [locationId],
  );
  return result.rows[0] ?? null;
}

async function openCount(db: Queryable, locationId: string) {
  const result = await db.query<{ id: string; count_number: string }>(
    `SELECT id, count_number FROM stock_count WHERE location_id = $1 AND status IN ('COUNTING', 'SUBMITTED')`, [locationId],
  );
  return result.rows[0] ?? null;
}

const alreadyOpen = (open: { id: string; count_number: string }) => new AppError(409, 'COUNT_ALREADY_OPEN',
  `Count ${open.count_number} is still open for this location; finish or cancel it first`,
  { count_id: open.id, count_number: open.count_number });

/** Mahir 4.7 D-2: the location's DAILY count of that business date that is not cancelled. `date` null = the database's today. */
async function dailyCount(db: Queryable, locationId: string, date: string | null) {
  const result = await db.query<{ id: string; count_number: string }>(
    `SELECT id, count_number FROM stock_count
     WHERE location_id = $1 AND count_type = 'DAILY' AND status <> 'CANCELLED'
       AND business_date = COALESCE($2::date, (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date)`, [locationId, date],
  );
  return result.rows[0] ?? null;
}

const dailyExists = (daily: { id: string; count_number: string }) => new AppError(409, 'DAILY_COUNT_EXISTS',
  `The daily count of this location for this day is ${daily.count_number}; a second one is not allowed (start a surprise count instead)`,
  { count_id: daily.id, count_number: daily.count_number });

const advisoryLock = lockStockPair;

interface DraftRow { line_id: string; reason_id: string; note: string | null; chosen_by: string; chosen_at: Date }
const draftReasons = async (db: Queryable, countId: string) => (await db.query<DraftRow>(
  'SELECT line_id, reason_id, note, chosen_by, chosen_at FROM stock_count_line_reason WHERE stock_count_id = $1 ORDER BY line_id', [countId])).rows;

/**
 * Mahir 4.7 D-6: saves the finaliser's reasons of a SUBMITTED count (the header is locked by the caller), audited
 * SET_REASONS. Every rule is checked here first, naming the lines; the insert trigger repeats them.
 */
async function writeReasons(client: PoolClient, header: HeaderRow, lines: CountLineReasonInput[], auth: AuthContext): Promise<void> {
  if (header.status !== 'SUBMITTED') throw statusConflict(header, 'given reasons');
  const lineIds = lines.map(l => l.line_id);
  const found = await client.query<{ id: string; direction: 'DOWN' | 'UP' | null }>(
    `SELECT id, CASE WHEN counted_quantity - book_at_count < 0 THEN 'DOWN' WHEN counted_quantity - book_at_count > 0 THEN 'UP' END AS direction
     FROM stock_count_line WHERE stock_count_id = $1 AND id = ANY($2::uuid[])`, [header.id, lineIds],
  );
  const direction = new Map(found.rows.map(r => [r.id, r.direction]));
  const unknown = lineIds.filter(id => !direction.has(id));
  if (unknown.length > 0) throw new AppError(400, 'UNKNOWN_COUNT_LINE', 'Some lines do not belong to this count', { line_ids: unknown });
  const noDifference = lineIds.filter(id => direction.get(id) === null);
  if (noDifference.length > 0) {
    throw new AppError(409, 'COUNT_REASON_NO_DIFFERENCE', 'A reason is chosen only for a line with a difference', { line_ids: noDifference });
  }
  // Reasons FOR SHARE in id order (the trigger takes the same lock): a rename or close in flight is waited for.
  const reasonIds = [...new Set(lines.map(l => l.reason_id))].sort();
  const reasons = new Map((await client.query<{ id: string; branch_id: string; active: boolean; direction: string; note_required: boolean }>(
    'SELECT id, branch_id, active, direction, note_required FROM stock_count_reason WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
    [reasonIds])).rows.filter(r => r.branch_id === auth.branchId).map(r => [r.id, r]));
  const missing = reasonIds.filter(id => !reasons.has(id));
  if (missing.length > 0) throw new AppError(404, 'COUNT_REASON_NOT_FOUND', 'Count-difference reason not found', { reason_ids: missing });
  const before = await draftReasons(client, header.id);
  const current = new Map(before.map(d => [d.line_id, d.reason_id]));
  const failing = (test: (line: CountLineReasonInput) => boolean) => lines.filter(test).map(l => l.line_id);
  const closed = failing(l => !reasons.get(l.reason_id)!.active && current.get(l.line_id) !== l.reason_id);
  if (closed.length > 0) throw new AppError(409, 'COUNT_REASON_CLOSED', 'This reason is closed; choose another', { line_ids: closed });
  const wrongWay = failing(l => !['BOTH', direction.get(l.line_id)].includes(reasons.get(l.reason_id)!.direction));
  if (wrongWay.length > 0) {
    throw new AppError(409, 'COUNT_REASON_DIRECTION', 'This reason is not for this direction of difference (kam / zyada)', { line_ids: wrongWay });
  }
  const noNote = failing(l => reasons.get(l.reason_id)!.note_required && l.note === null);
  if (noNote.length > 0) throw new AppError(400, 'COUNT_REASON_NOTE_REQUIRED', 'This reason needs a note', { line_ids: noNote });
  // Unchanged lines are left alone, a chosen line is UPDATEd and only a new one INSERTed: the insert trigger refuses a
  // closed reason before an ON CONFLICT is looked at, and a reason closed after it was chosen stays valid (4.6 D-3).
  const existing = new Map(before.map(d => [d.line_id, d]));
  for (const line of [...lines].sort((a, b) => (a.line_id < b.line_id ? -1 : 1))) {
    const old = existing.get(line.line_id);
    if (old && old.reason_id === line.reason_id && old.note === line.note) continue;
    await client.query(old
      ? 'UPDATE stock_count_line_reason SET reason_id = $2, note = $3, chosen_by = $4 WHERE line_id = $1'
      : 'INSERT INTO stock_count_line_reason (line_id, reason_id, note, chosen_by) VALUES ($1, $2, $3, $4)',
    [line.line_id, line.reason_id, line.note, auth.userId]);
  }
  await audit(client, auth, 'SET_REASONS', header.id, { count_number: header.count_number, round: header.round, reasons: before },
    { count_number: header.count_number, round: header.round, reasons: await draftReasons(client, header.id) });
}

/**
 * Mahir 4.7 D-7, before any ledger write of finalise: every line with a difference has a reason that fits its
 * direction and has its note (a recount may have changed the difference). The result trigger repeats it.
 */
async function checkReasonsForPosting(client: PoolClient, countId: string): Promise<void> {
  const rows = (await client.query<{ id: string; problem: 'REQUIRED' | 'DIRECTION' | 'NOTE' | null }>(
    `SELECT l.id,
            CASE WHEN lr.line_id IS NULL THEN 'REQUIRED'
                 WHEN rs.direction <> 'BOTH' AND rs.direction <> CASE WHEN l.counted_quantity - l.book_at_count < 0 THEN 'DOWN' ELSE 'UP' END THEN 'DIRECTION'
                 WHEN rs.note_required AND lr.note IS NULL THEN 'NOTE' END AS problem
     FROM stock_count_line l
     LEFT JOIN stock_count_line_reason lr ON lr.line_id = l.id
     LEFT JOIN stock_count_reason rs ON rs.id = lr.reason_id
     WHERE l.stock_count_id = $1 AND l.counted_quantity - l.book_at_count <> 0
     ORDER BY l.line_no`, [countId])).rows;
  const ids = (problem: string) => rows.filter(r => r.problem === problem).map(r => r.id);
  if (ids('REQUIRED').length > 0) {
    throw new AppError(409, 'COUNT_REASON_REQUIRED', 'Every line with a difference needs a reason before the count is posted', { line_ids: ids('REQUIRED') });
  }
  if (ids('DIRECTION').length > 0) {
    throw new AppError(409, 'COUNT_REASON_DIRECTION', 'This reason is not for this direction of difference (kam / zyada)', { line_ids: ids('DIRECTION') });
  }
  if (ids('NOTE').length > 0) throw new AppError(400, 'COUNT_REASON_NOTE_REQUIRED', 'This reason needs a note', { line_ids: ids('NOTE') });
}

const COUNT_REASON_SELECT = `
  SELECT r.id, r.name, r.direction, r.note_required, r.active, r.sort_order, r.seed_code IS NOT NULL AS seeded,
         r.seed_code IS DISTINCT FROM 'OTHER' AS can_close,
         (SELECT count(*)::int FROM stock_count_result cr WHERE cr.reason_id = r.id) AS used_count,
         -- The guard's rule (COUNT_REASON_IN_USE): chosen on any line, posted or not, keeps name, direction and note rule.
         NOT EXISTS (SELECT 1 FROM stock_count_result cr WHERE cr.reason_id = r.id)
           AND NOT EXISTS (SELECT 1 FROM stock_count_line_reason lr WHERE lr.reason_id = r.id) AS can_rename
  FROM stock_count_reason r`;

/** The 10 starting reasons of the branch (D-5), written once by the database (idempotent). */
async function seedCountReasons(db: Queryable, branchId: string): Promise<void> {
  const seeded = (await db.query('SELECT 1 FROM stock_count_reason WHERE branch_id = $1 AND seed_code IS NOT NULL LIMIT 1', [branchId])).rows[0];
  if (!seeded) await db.query('SELECT inventory_seed_count_reasons($1)', [branchId]);
}

const readCountReason = async (db: Queryable, id: string) => (await db.query<CountReason>(`${COUNT_REASON_SELECT} WHERE r.id = $1`, [id])).rows[0]!;

async function readDailyList(db: Queryable, locationId: string): Promise<DailyListItem[]> {
  return (await db.query<DailyListItem>(
    `SELECT d.item_id, im.item_code, im.item_name, um.name AS base_uom, d.active
     FROM stock_count_daily_item d JOIN item_master im ON im.id = d.item_id JOIN uom_master um ON um.id = im.base_uom_id
     WHERE d.location_id = $1 ORDER BY d.active DESC, im.item_name, d.item_id`, [locationId])).rows;
}

const LIST_ROLES: readonly string[] = ['OWNER', 'MANAGER'];

type MovementRow = Omit<StockMovement, 'created_at'> & { created_at: Date };

async function insertAdjustment(client: PoolClient, auth: AuthContext, itemId: string, locationId: string, delta: string, reason: string) {
  const result = await client.query<MovementRow>(
    `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason)
     VALUES ($1, $2, $3, 'ADJUSTMENT', $4::numeric, $5)
     RETURNING id, item_id, location_id, movement_type, quantity_delta, reason, created_at`,
    [randomUUID(), itemId, locationId, delta, reason],
  );
  const row = result.rows[0];
  if (!row) throw new Error('Stock movement insert did not return a record');
  const movement: StockMovement = { ...row, created_at: row.created_at.toISOString() };
  await appendStockMovementAudit(client, auth, movement);
  return movement;
}

/**
 * Live data (design 4.2): the count's COUNT change (its list row, no
 * quantity) and a STOCK_POSITION for every pair the transaction moved (a
 * finalise's adjustments), in one writer call at the end; the answer carries
 * the new live_version.
 */
async function liveRecord(client: PoolClient, auth: AuthContext, count: StockCountRecord): Promise<StockCountRecord> {
  return withLiveVersion(count, await writeLiveChanges(client, auth, { counts: [count] }));
}

export class PgStockCountRepository implements StockCountRepository {
  constructor(private readonly pool: Pool) {}

  /** Opens a transaction, locks the count header (first lock, design 1.6) and hands it to `work`; null when not found. */
  private async withLockedCount(id: string, auth: AuthContext, work: (client: PoolClient, header: HeaderRow) => Promise<StockCountRecord>) {
    // Mahir 4.7: the new guards' refusals are answered as the API's errors (mapCountGuard).
    return guarded(() => withTransaction(this.pool, async (client) => {
      const header = await selectHeader(client, id, auth, await allowedLocationIds(client, auth), true);
      if (!header) return null;
      markRecordLocked(client, 'COUNT', header.id);
      return work(client, header);
    }));
  }

  async start(input: StockCountStartInput, auth: AuthContext): Promise<StockCountRecord | null> {
    const countType = input.count_type ?? 'SURPRISE';
    try {
      return await withTransaction(this.pool, async (client) => {
        // Location FOR SHARE: it cannot be deactivated while the count starts.
        const location = await lockLocation(client, input.location_id);
        if (!location || location.branch_id !== auth.branchId) return null;
        const scope = await allowedLocationIds(client, auth);
        if (scope && !scope.includes(location.id)) return null;
        if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', 'A count cannot be started in an inactive location');
        if (countType === 'DAILY') {
          const daily = await dailyCount(client, location.id, input.business_date ?? null);
          if (daily) throw dailyExists(daily);
        }
        const open = await openCount(client, location.id);
        if (open) throw alreadyOpen(open);

        let items: ItemRow[];
        let skipped: StockCountRecord['skipped'];
        if (input.use_daily_list) {
          // LIST (D-4): the list's active rows; items switched off or without a stock record here are left out and named.
          const listed = await client.query<ItemRow>(
            `SELECT im.id, im.branch_id, im.active, im.item_name,
                    EXISTS (SELECT 1 FROM stock_movement sm WHERE sm.item_id = im.id AND sm.location_id = $1) AS has_stock
             FROM stock_count_daily_item d JOIN item_master im ON im.id = d.item_id
             WHERE d.location_id = $1 AND d.active ORDER BY im.id FOR SHARE OF im`,
            [location.id],
          );
          if (listed.rows.length === 0) {
            throw new AppError(400, 'DAILY_LIST_EMPTY', 'This location has no daily count list yet; add items to it or count all items');
          }
          const byName = (a: ItemRow, b: ItemRow) => a.item_name.localeCompare(b.item_name) || (a.id < b.id ? -1 : 1);
          items = listed.rows.filter(r => r.active && r.has_stock).sort(byName);
          skipped = listed.rows.filter(r => !(r.active && r.has_stock)).sort(byName).map(r => ({ item_id: r.id, item_name: r.item_name }));
          if (items.length === 0) {
            throw new AppError(400, 'NO_ITEMS_TO_COUNT', 'No item of the daily count list is active with a stock record at this location', { skipped });
          }
        } else if (input.item_ids) {
          items = checkChosenItems(await lockItems(client, input.item_ids, location.id), input.item_ids, auth);
        } else {
          // ALL (design 5.1): every active item with a ledger entry here, zero or negative balances included.
          const all = await client.query<ItemRow>(
            `SELECT im.id, im.branch_id, im.active, im.item_name, true AS has_stock
             FROM item_master im
             WHERE im.branch_id = $1 AND im.active
               AND EXISTS (SELECT 1 FROM stock_movement sm WHERE sm.item_id = im.id AND sm.location_id = $2)
             ORDER BY im.id FOR SHARE OF im`,
            [auth.branchId, location.id],
          );
          items = [...all.rows].sort((a, b) => a.item_name.localeCompare(b.item_name) || (a.id < b.id ? -1 : 1));
          if (items.length === 0) {
            throw new AppError(400, 'NO_ITEMS_TO_COUNT', 'No active item has a stock record at this location');
          }
        }
        const id = randomUUID();
        // business_date NULL = today: the insert trigger fills it and repeats the date rule (D-3) and the Kitchen rule (D-9).
        await client.query(
          `INSERT INTO stock_count (id, location_id, scope, note, started_by, count_type, business_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7::date)`,
          [id, location.id, input.use_daily_list ? 'LIST' : input.item_ids ? 'SELECTED' : 'ALL', input.note ?? null, auth.userId,
            countType, input.business_date ?? null],
        );
        await insertLines(client, id, 1, items.map(i => i.id));
        // Live data: the new count is invisible to others until commit, as good as its lock.
        markRecordLocked(client, 'COUNT', id);
        const header = await refreshed(client, id, auth);
        await audit(client, auth, 'START', id, null, { ...(await snapshot(client, header)), ...(skipped ? { skipped } : {}) });
        const started = await liveRecord(client, auth, await record(client, header));
        return skipped ? { ...started, skipped } : started;
      });
    } catch (error) {
      // Two starts for the same location at the same moment: the unique indexes decide.
      if (countType === 'DAILY' && (violates(error, 'stock_count_one_daily_per_day') || isOpenCountViolation(error))) {
        const daily = await dailyCount(this.pool, input.location_id, input.business_date ?? null);
        if (daily) throw dailyExists(daily);
      }
      if (isOpenCountViolation(error)) {
        const open = await openCount(this.pool, input.location_id);
        if (open) throw alreadyOpen(open);
      }
      throw mapCountGuard(error);
    }
  }

  async list(query: StockCountListQuery, auth: AuthContext): Promise<StockCountSummary[]> {
    const result = await readerFor(this.pool).query<Omit<StockCountSummary, 'created_at' | 'updated_at' | 'submitted_at' | 'finalised_at'> & {
      created_at: Date; updated_at: Date; submitted_at: Date | null; finalised_at: Date | null;
    }>(
      `SELECT sc.id, sc.count_number, sc.location_id, sl.name AS location_name, sc.scope, sc.status, sc.round,
              sc.count_type, to_char(sc.business_date, 'YYYY-MM-DD') AS business_date,
              (SELECT count(*) FROM stock_count_line l WHERE l.stock_count_id = sc.id)::int AS line_count,
              (SELECT count(*) FROM stock_count_line l WHERE l.stock_count_id = sc.id AND l.counted_quantity IS NOT NULL)::int AS counted_line_count,
              sc.started_by, u.display_name AS started_by_name, sc.created_at, sc.updated_at, sc.submitted_at, sc.finalised_at,
              sc.live_version::text AS live_version,
              v.n AS difference_line_count, v.short_value::text AS short_value, v.over_value::text AS over_value,
              CASE WHEN v.n IS NULL THEN NULL ELSE sc.status = 'SUBMITTED' END AS value_estimated
       FROM stock_count sc
       JOIN stock_location sl ON sl.id = sc.location_id
       LEFT JOIN app_user u ON u.id::text = sc.started_by
       -- Mahir 4.7 5.1: FINALISED = the stored values; SUBMITTED = today's cost (estimate); otherwise none.
       LEFT JOIN LATERAL (
         SELECT count(*) FILTER (WHERE x.diff <> 0)::int AS n,
                COALESCE(sum(x.value) FILTER (WHERE x.value < 0), 0)::numeric(18,2) AS short_value,
                COALESCE(sum(x.value) FILTER (WHERE x.value > 0), 0)::numeric(18,2) AS over_value
         FROM stock_count_line l
         JOIN item_master im ON im.id = l.item_id
         LEFT JOIN stock_count_result r ON r.stock_count_line_id = l.id
         LEFT JOIN item_cost ic ON ic.item_id = l.item_id
         CROSS JOIN LATERAL (SELECT
           CASE WHEN sc.status = 'FINALISED' THEN r.difference_quantity ELSE l.counted_quantity - l.book_at_count END AS diff,
           CASE WHEN sc.status = 'FINALISED' THEN r.difference_value
                ELSE round((l.counted_quantity - l.book_at_count) * COALESCE(ic.avg_cost, im.default_price), 2) END AS value) x
         WHERE l.stock_count_id = sc.id) v ON sc.status IN ('SUBMITTED', 'FINALISED')
       WHERE sl.branch_id = $1 AND ($2::text IS NULL OR sc.status = $2) AND ($3::uuid IS NULL OR sc.location_id = $3)
         AND ($4::uuid[] IS NULL OR sc.location_id = ANY($4::uuid[]))
         AND ($5::text IS NULL OR sc.count_type = $5)
         AND ($6::date IS NULL OR COALESCE(sc.business_date, (sc.created_at AT TIME ZONE 'Asia/Karachi')::date) = $6::date)
         AND ($7::date IS NULL OR COALESCE(sc.business_date, (sc.created_at AT TIME ZONE 'Asia/Karachi')::date) >= $7::date)
         AND ($8::date IS NULL OR COALESCE(sc.business_date, (sc.created_at AT TIME ZONE 'Asia/Karachi')::date) <= $8::date)
       ORDER BY sc.created_at DESC, sc.id`,
      [auth.branchId, query.status ?? null, query.location_id ?? null, await allowedLocationIds(this.pool, auth), query.count_type ?? null,
        query.business_date ?? null, query.date_from ?? null, query.date_to ?? null],
    );
    return result.rows.map(row => ({
      ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
      submitted_at: iso(row.submitted_at), finalised_at: iso(row.finalised_at),
    }));
  }

  async get(id: string, auth: AuthContext): Promise<StockCountRecord | null> {
    const db = readerFor(this.pool);
    const header = await selectHeader(db, id, auth, await allowedLocationIds(this.pool, auth), false);
    return header ? record(db, header) : null;
  }

  async addLines(id: string, itemIds: string[], auth: AuthContext): Promise<StockCountRecord | null> {
    return this.withLockedCount(id, auth, async (client, header) => {
      if (header.status !== 'COUNTING') throw statusConflict(header, 'changed');
      const location = await lockLocation(client, header.location_id);
      if (!location?.active) throw new AppError(409, 'LOCATION_INACTIVE', 'Items cannot be added to a count of an inactive location');
      const items = checkChosenItems(await lockItems(client, itemIds, header.location_id), itemIds, auth);
      const existing = await client.query<{ item_id: string; max: number }>(
        `SELECT item_id, max(line_no) OVER () AS max FROM stock_count_line WHERE stock_count_id = $1`, [header.id],
      );
      const onCount = new Set(existing.rows.map(r => r.item_id));
      const duplicate = items.filter(i => onCount.has(i.id));
      if (duplicate.length > 0) {
        throw new AppError(409, 'ITEM_ALREADY_IN_COUNT', `Already on this count: ${duplicate.map(i => i.item_name).join(', ')}`,
          { item_ids: duplicate.map(i => i.id) });
      }
      const before = await snapshot(client, header);
      await insertLines(client, header.id, (existing.rows[0]?.max ?? 0) + 1, items.map(i => i.id));
      const after = await refreshed(client, header.id, auth);
      await audit(client, auth, 'ADD_LINES', header.id, before, { ...(await snapshot(client, after)), added_item_ids: items.map(i => i.id) });
      return liveRecord(client, auth, await record(client, after));
    });
  }

  async saveEntries(id: string, input: StockCountEntriesInput, auth: AuthContext): Promise<StockCountRecord | null> {
    return this.withLockedCount(id, auth, async (client, header) => {
      if (header.status !== 'COUNTING') throw statusConflict(header, 'changed');
      const lines = await client.query<{ id: string; item_id: string }>(
        'SELECT id, item_id FROM stock_count_line WHERE stock_count_id = $1', [header.id],
      );
      const itemByLine = new Map(lines.rows.map(r => [r.id, r.item_id]));
      const unknown = input.entries.filter(e => !itemByLine.has(e.line_id)).map(e => e.line_id);
      if (unknown.length > 0) {
        throw new AppError(400, 'UNKNOWN_COUNT_LINE', 'Some lines do not belong to this count', { line_ids: unknown });
      }
      const touched = input.entries.map(e => e.line_id);
      const before = await rawLines(client, header.id, touched);
      // One UPDATE per line in item-id order (design 1.5 item 4): every line of a
      // count has the same location, so this is the global lockPairs order.
      const ordered = [...input.entries].sort((a, b) => (itemByLine.get(a.line_id)! < itemByLine.get(b.line_id)! ? -1 : 1));
      for (const entry of ordered) {
        await client.query(
          `UPDATE stock_count_line SET
             counted_quantity = $2::numeric,
             counted_by = CASE WHEN $2::numeric IS NULL THEN NULL
                               WHEN counted_quantity IS DISTINCT FROM $2::numeric THEN $3 ELSE counted_by END,
             note = CASE WHEN $4::boolean THEN $5 ELSE note END,
             updated_at = clock_timestamp()
           WHERE id = $1`,
          [entry.line_id, entry.counted_quantity, auth.userId, entry.note !== undefined, entry.note ?? null],
        );
      }
      await audit(client, auth, 'SAVE', header.id,
        { count_number: header.count_number, round: header.round, lines: before },
        { count_number: header.count_number, round: header.round, lines: await rawLines(client, header.id, touched) });
      return liveRecord(client, auth, await record(client, header));
    });
  }

  async submit(id: string, auth: AuthContext): Promise<StockCountRecord | null> {
    return this.withLockedCount(id, auth, async (client, header) => {
      if (header.status !== 'COUNTING') throw statusConflict(header, 'submitted');
      const missing = await client.query<{ id: string }>(
        'SELECT id FROM stock_count_line WHERE stock_count_id = $1 AND counted_quantity IS NULL ORDER BY line_no', [header.id],
      );
      if (missing.rows.length > 0) {
        throw new AppError(400, 'COUNT_INCOMPLETE', `${missing.rows.length} line(s) have no counted quantity yet`,
          { line_ids: missing.rows.map(r => r.id) });
      }
      const before = await snapshot(client, header);
      await client.query(
        `UPDATE stock_count SET status = 'SUBMITTED', submitted_by = $2, submitted_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE id = $1`, [header.id, auth.userId],
      );
      const after = await refreshed(client, header.id, auth);
      await audit(client, auth, 'SUBMIT', header.id, before, await snapshot(client, after));
      const lineCount = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM stock_count_line WHERE stock_count_id = $1', [header.id]);
      await emitCountSubmitted(client, auth, header, lineCount.rows[0]!.n);
      return liveRecord(client, auth, await record(client, after));
    });
  }

  async sendBack(id: string, input: StockCountSendBackInput, auth: AuthContext): Promise<StockCountRecord | null> {
    return this.withLockedCount(id, auth, async (client, header) => {
      if (header.status !== 'SUBMITTED') throw statusConflict(header, 'sent back');
      const lines = await client.query<{ id: string; item_id: string }>(
        'SELECT id, item_id FROM stock_count_line WHERE stock_count_id = $1', [header.id],
      );
      const itemByLine = new Map(lines.rows.map(r => [r.id, r.item_id]));
      const unknown = input.line_ids.filter(lineId => !itemByLine.has(lineId));
      if (unknown.length > 0) {
        throw new AppError(400, 'UNKNOWN_COUNT_LINE', 'Some lines do not belong to this count', { line_ids: unknown });
      }
      const before = await snapshot(client, header);
      const round = header.round + 1;
      await client.query(
        `UPDATE stock_count SET status = 'COUNTING', round = $2, recount_reason = $3, submitted_by = NULL, submitted_at = NULL,
                updated_at = clock_timestamp() WHERE id = $1`,
        [header.id, round, input.reason],
      );
      // Only the chosen lines are emptied (design 5.4); the earlier values stay in the audit.
      const ordered = [...input.line_ids].sort((a, b) => (itemByLine.get(a)! < itemByLine.get(b)! ? -1 : 1));
      for (const lineId of ordered) {
        await client.query(
          `UPDATE stock_count_line SET counted_quantity = NULL, counted_by = NULL, recount_round = $2, updated_at = clock_timestamp()
           WHERE id = $1`, [lineId, round],
        );
      }
      const after = await refreshed(client, header.id, auth);
      await audit(client, auth, 'SEND_BACK', header.id, before,
        { ...(await snapshot(client, after)), recount_line_ids: input.line_ids, reason: input.reason });
      await emitCountReviewResolved(client, auth, header, 'SENT_BACK');
      return liveRecord(client, auth, await record(client, after));
    });
  }

  async finalise(id: string, input: StockCountFinaliseInput, auth: AuthContext): Promise<StockCountRecord | null> {
    return this.withLockedCount(id, auth, async (client, header) => {
      // 1. Count header (locked above), status and the reviewed round.
      if (header.status !== 'SUBMITTED') throw statusConflict(header, 'finalised');
      if (header.round !== input.round) {
        throw new AppError(409, 'COUNT_CHANGED',
          `Stock count ${header.count_number} changed since it was reviewed (round ${input.round}, now ${header.round}); review it again`,
          { round: header.round });
      }
      // 1b. Mahir 4.7 (contract 4 "Write order of Post"): reasons in the body are saved first, after the header lock.
      if (input.reasons) await writeReasons(client, header, input.reasons, auth);
      // 2. Location FOR SHARE, then items FOR SHARE in id order (design 1.6).
      const location = await lockLocation(client, header.location_id);
      if (!location?.active) throw new AppError(409, 'LOCATION_INACTIVE', 'A count of an inactive location cannot be finalised');
      const lineItems = await client.query<{ item_id: string }>(
        'SELECT item_id FROM stock_count_line WHERE stock_count_id = $1 ORDER BY item_id', [header.id],
      );
      const itemIds = lineItems.rows.map(r => r.item_id);
      const items = await lockItems(client, itemIds, header.location_id);
      const inactive = items.filter(i => !i.active);
      if (inactive.length > 0) {
        throw new AppError(409, 'ITEM_INACTIVE', `Inactive items cannot be adjusted: ${inactive.map(i => i.item_name).join(', ')}`,
          { item_ids: inactive.map(i => i.id) });
      }
      // 2b. Q-046 (ADR-0019 update 3): a count gain of an item that needs kitchen
      // approval at a kitchen or its freezer is for an Owner / Manager finaliser
      // only, whoever holds count.finalise. Under the item locks (setting fixed);
      // the difference is fixed on the line. Database backstop: the audit-row trigger.
      if (!APPROVAL_ITEM_KITCHEN_STOCK_UP_ROLES.includes(auth.role)) {
        const gains = await client.query<{ line_id: string; item_id: string; item_name: string }>(
          `SELECT l.id AS line_id, l.item_id, im.item_name
           FROM stock_count_line l JOIN item_master im ON im.id = l.item_id
           WHERE l.stock_count_id = $1 AND l.counted_quantity - l.book_at_count > 0
             AND im.needs_kitchen_approval AND inventory_kitchen_of($2::uuid) IS NOT NULL
           ORDER BY l.line_no`,
          [header.id, header.location_id],
        );
        if (gains.rows.length > 0) {
          throw new AppError(403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY',
            `${APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE}: ${gains.rows.map(r => r.item_name).join(', ')}`,
            { lines: gains.rows });
        }
      }
      // 3. OQ-8: blocked while stock sent to this location is still waiting to be received.
      const pending = await client.query<{ line_id: string; item_name: string; transfer_numbers: string[] }>(
        `SELECT l.id AS line_id, im.item_name, array_agg(DISTINCT t.transfer_number ORDER BY t.transfer_number) AS transfer_numbers
         FROM stock_count_line l
         JOIN item_master im ON im.id = l.item_id
         JOIN stock_transfer_line tl ON tl.item_id = l.item_id
         JOIN stock_transfer t ON t.id = tl.stock_transfer_id
         WHERE l.stock_count_id = $1 AND t.to_location_id = $2 AND t.status = 'SENT'
         GROUP BY l.id, im.item_name, l.line_no ORDER BY l.line_no`,
        [header.id, header.location_id],
      );
      if (pending.rows.length > 0) {
        const numbers = [...new Set(pending.rows.flatMap(r => r.transfer_numbers))].join(', ');
        throw new AppError(409, 'PENDING_TRANSFERS_TO_LOCATION',
          `Stock sent to this location is still waiting to be received (${numbers}); receive it first`,
          { lines: pending.rows.map(r => ({ line_id: r.line_id, item_name: r.item_name, transfer_numbers: r.transfer_numbers })) });
      }
      // 4. Item + location advisory locks in item order (lockPairs order), then the figures under the locks.
      for (const itemId of itemIds) await advisoryLock(client, itemId, header.location_id);
      const figures = await client.query<{
        id: string; item_id: string; item_name: string; counted_quantity: string; book_at_count: string; ledger_seq_at_count: string;
        book_now: string; difference: string; has_difference: boolean; blocked: boolean;
      }>(
        `SELECT l.id, l.item_id, im.item_name, l.counted_quantity::text AS counted_quantity, l.book_at_count::text AS book_at_count,
                l.ledger_seq_at_count::text AS ledger_seq_at_count, COALESCE(b.balance, 0)::text AS book_now,
                (l.counted_quantity - l.book_at_count)::text AS difference,
                l.counted_quantity - l.book_at_count <> 0 AS has_difference,
                l.counted_quantity - l.book_at_count < 0 AND COALESCE(b.balance, 0) + l.counted_quantity - l.book_at_count < 0 AS blocked
         FROM stock_count_line l
         JOIN item_master im ON im.id = l.item_id
         LEFT JOIN LATERAL (SELECT sum(quantity_delta) AS balance FROM stock_movement
                            WHERE item_id = l.item_id AND location_id = $2) b ON true
         WHERE l.stock_count_id = $1 ORDER BY l.item_id`,
        [header.id, header.location_id],
      );
      // 5. OQ-9 / ADR-0018: an outgoing adjustment may not end below zero; those lines go back for recount.
      const blocked = figures.rows.filter(f => f.blocked);
      if (blocked.length > 0) {
        throw new AppError(409, 'COUNT_ADJUSTMENT_NEGATIVE',
          `The adjustment would take the balance below zero for: ${blocked.map(f => f.item_name).join(', ')}; send these lines back for recount`,
          { lines: blocked.map(f => ({ line_id: f.id, item_name: f.item_name, book_now: f.book_now, difference_quantity: f.difference })) });
      }
      // 5b. Mahir 4.7 D-7 (PKQ-204): a reason on every line with a difference, before any ledger write.
      await checkReasonsForPosting(client, header.id);
      const before = await snapshot(client, header);
      // 6. One ADJUSTMENT per non-zero difference, one result per line.
      const reason = `${COUNT_REASON_PREFIX}${header.count_number}`;
      for (const f of figures.rows) {
        const movement = f.has_difference
          ? await insertAdjustment(client, auth, f.item_id, header.location_id, f.difference, reason)
          : null;
        await client.query(
          `INSERT INTO stock_count_result (id, stock_count_line_id, counted_quantity, book_at_count, ledger_seq_at_count,
             book_at_finalise, difference_quantity, adjustment_movement_id)
           VALUES ($1, $2, $3::numeric, $4::numeric, $5::bigint, $6::numeric, $7::numeric, $8)`,
          [randomUUID(), f.id, f.counted_quantity, f.book_at_count, f.ledger_seq_at_count, f.book_now, f.difference, movement?.id ?? null],
        );
      }
      await client.query(
        `UPDATE stock_count SET status = 'FINALISED', finalised_by = $2, finalised_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE id = $1`, [header.id, auth.userId],
      );
      const after = await refreshed(client, header.id, auth);
      const results = await client.query(
        `SELECT r.stock_count_line_id, r.book_at_finalise::text AS book_at_finalise, r.difference_quantity::text AS difference_quantity,
                r.adjustment_movement_id, r.reason_id, r.reason_note, r.unit_cost::text AS unit_cost, r.cost_source,
                r.difference_value::text AS difference_value
         FROM stock_count_result r JOIN stock_count_line l ON l.id = r.stock_count_line_id WHERE l.stock_count_id = $1 ORDER BY l.line_no`,
        [header.id],
      );
      await audit(client, auth, 'FINALISE', header.id, before,
        { ...(await snapshot(client, after)), results: results.rows, note: input.note ?? null });
      await emitCountReviewResolved(client, auth, header, 'FINALISED');
      return liveRecord(client, auth, await record(client, after));
    });
  }

  async cancel(id: string, reason: string, auth: AuthContext): Promise<StockCountRecord | null> {
    return this.withLockedCount(id, auth, async (client, header) => {
      if (header.status !== 'COUNTING' && header.status !== 'SUBMITTED') throw statusConflict(header, 'cancelled');
      const before = await snapshot(client, header);
      await client.query(
        `UPDATE stock_count SET status = 'CANCELLED', status_reason = $2, updated_at = clock_timestamp() WHERE id = $1`,
        [header.id, reason],
      );
      const after = await refreshed(client, header.id, auth);
      await audit(client, auth, 'CANCEL', header.id, before, await snapshot(client, after));
      await emitCountReviewResolved(client, auth, header, 'CANCELLED');
      return liveRecord(client, auth, await record(client, after));
    });
  }

  async movementsSince(id: string, lineId: string, auth: AuthContext): Promise<StockCountMovementSince[] | null> {
    const db = readerFor(this.pool);
    const header = await selectHeader(db, id, auth, await allowedLocationIds(this.pool, auth), false);
    if (!header) return null;
    const line = await db.query<{ item_id: string; ledger_seq_at_count: string | null; adjustment_movement_id: string | null }>(
      `SELECT l.item_id, l.ledger_seq_at_count::text AS ledger_seq_at_count, r.adjustment_movement_id
       FROM stock_count_line l LEFT JOIN stock_count_result r ON r.stock_count_line_id = l.id
       WHERE l.id = $1 AND l.stock_count_id = $2`,
      [lineId, header.id],
    );
    const row = line.rows[0];
    if (!row) return null;
    if (row.ledger_seq_at_count === null) return [];
    const result = await db.query<Omit<StockCountMovementSince, 'created_at'> & { created_at: Date }>(
      `SELECT sm.id, sm.movement_type, sm.quantity_delta::text AS quantity_delta, sm.reason, sm.created_at,
              CASE WHEN COALESCE(t1.id, t2.id) IS NOT NULL THEN 'TRANSFER'
                   WHEN gr.id IS NOT NULL THEN 'RECEIPT'
                   WHEN sc.id IS NOT NULL THEN 'COUNT'
                   WHEN sa.id IS NOT NULL THEN 'ADJUSTMENT' END AS document_type,
              COALESCE(t1.transfer_number, t2.transfer_number, gr.supplier_bill_no, sc.count_number,
                       'ADJ-' || lpad(sa.adjustment_number::text, greatest(6, length(sa.adjustment_number::text)), '0')) AS document_number
       FROM stock_movement sm
       LEFT JOIN stock_transfer_line tl1 ON tl1.out_movement_id = sm.id
       LEFT JOIN stock_transfer t1 ON t1.id = tl1.stock_transfer_id
       LEFT JOIN stock_transfer_settlement s ON s.movement_id = sm.id OR s.excess_movement_id = sm.id
       LEFT JOIN stock_transfer_line tl2 ON tl2.id = s.stock_transfer_line_id
       LEFT JOIN stock_transfer t2 ON t2.id = tl2.stock_transfer_id
       LEFT JOIN goods_receipt_line grl ON grl.stock_movement_id = sm.id
       LEFT JOIN goods_receipt gr ON gr.id = grl.goods_receipt_id
       LEFT JOIN stock_count_result cr ON cr.adjustment_movement_id = sm.id
       LEFT JOIN stock_count_line cl ON cl.id = cr.stock_count_line_id
       LEFT JOIN stock_count sc ON sc.id = cl.stock_count_id
       LEFT JOIN stock_adjustment_posting ap ON ap.stock_movement_id = sm.id
       LEFT JOIN stock_adjustment sa ON sa.id = ap.adjustment_id
       WHERE sm.item_id = $1 AND sm.location_id = $2 AND sm.ledger_seq > $3::bigint
         AND sm.id IS DISTINCT FROM $4::uuid
         AND ($5::timestamptz IS NULL OR sm.created_at <= $5::timestamptz)
       ORDER BY sm.ledger_seq`,
      [row.item_id, header.location_id, row.ledger_seq_at_count, row.adjustment_movement_id, header.finalised_at],
    );
    return result.rows.map(r => ({ ...r, created_at: r.created_at.toISOString() }));
  }

  async pendingTransfersIn(locationId: string, auth: AuthContext): Promise<PendingTransferIn[] | null> {
    const db = readerFor(this.pool);
    const location = await db.query<{ id: string }>('SELECT id FROM stock_location WHERE id = $1 AND branch_id = $2', [locationId, auth.branchId]);
    if (!location.rows[0]) return null;
    const scope = await allowedLocationIds(this.pool, auth);
    if (scope && !scope.includes(locationId)) return null;
    const result = await db.query<Omit<PendingTransferIn, 'created_at'> & { created_at: Date }>(
      `SELECT t.id, t.transfer_number, fl.name AS from_location_name, t.created_at
       FROM stock_transfer t JOIN stock_location fl ON fl.id = t.from_location_id
       WHERE t.to_location_id = $1 AND t.status = 'SENT' ORDER BY t.created_at, t.id`,
      [locationId],
    );
    return result.rows.map(r => ({ ...r, created_at: r.created_at.toISOString() }));
  }

  /* ---------- Mahir 4.7 (docs/engineering/mahir-4.7-closing-contract.md 5) ---------- */

  async setReasons(id: string, lines: CountLineReasonInput[], auth: AuthContext): Promise<StockCountRecord | null> {
    return this.withLockedCount(id, auth, async (client, header) => {
      await writeReasons(client, header, lines, auth);
      return liveRecord(client, auth, await record(client, await refreshed(client, header.id, auth)));
    });
  }

  async listReasons(includeClosed: boolean, auth: AuthContext): Promise<CountReason[]> {
    const db = readerFor(this.pool);
    await seedCountReasons(db, auth.branchId);
    return (await db.query<CountReason>(
      `${COUNT_REASON_SELECT} WHERE r.branch_id = $1 AND ($2::boolean OR r.active) ORDER BY r.sort_order, lower(r.name), r.id`, [auth.branchId, includeClosed],
    )).rows;
  }

  createReason(input: ReasonCreate, auth: AuthContext): Promise<CountReason> {
    return guarded(() => withTransaction(this.pool, async client => {
      const actor = await readActor(client, auth, { lock: true });
      await seedCountReasons(client, auth.branchId);
      const id = randomUUID();
      await client.query(
        'INSERT INTO stock_count_reason (id, branch_id, name, direction, note_required, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
        [id, auth.branchId, input.name, input.direction, input.note_required ?? false, actor.id],
      );
      return readCountReason(client, id);
    }));
  }

  updateReason(id: string, input: ReasonUpdate, auth: AuthContext): Promise<CountReason | null> {
    return guarded(() => withTransaction(this.pool, async client => {
      const actor = await readActor(client, auth, { lock: true });
      // The row lock orders this change against a first use in flight (a chosen line locks its reason FOR SHARE).
      const found = (await client.query<{ branch_id: string; seed_code: string | null }>(
        'SELECT branch_id, seed_code FROM stock_count_reason WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!found || found.branch_id !== auth.branchId) return null;
      // D-5: "Doosri wajah" stays open, for both directions, with a note (CHECK stock_count_reason_other_fixed).
      if (found.seed_code === 'OTHER' && (input.active === false || (input.direction !== undefined && input.direction !== 'BOTH')
        || input.note_required === false)) throw otherFixed();
      const current = await readCountReason(client, id);
      const renames = (input.name !== undefined && input.name !== current.name) || (input.direction !== undefined && input.direction !== current.direction)
        || (input.note_required !== undefined && input.note_required !== current.note_required);
      if (renames && !current.can_rename) {
        throw new AppError(409, 'COUNT_REASON_IN_USE', 'A count already uses this reason: its name, direction and note rule stay; close it and add a new one');
      }
      await client.query(
        `UPDATE stock_count_reason
         SET name = COALESCE($2, name), direction = COALESCE($3, direction), note_required = COALESCE($4, note_required), active = COALESCE($5, active),
             sort_order = COALESCE($6, sort_order), updated_by = $7
         WHERE id = $1`,
        [id, input.name ?? null, input.direction ?? null, input.note_required ?? null, input.active ?? null, input.sort_order ?? null, actor.id],
      );
      return readCountReason(client, id);
    }));
  }

  /** Location of the branch and, for a Kitchen login, of its kitchen set; else null (404). */
  private async scopedLocation(db: Queryable, locationId: string, auth: AuthContext, lock: boolean) {
    const location = (await db.query<{ id: string; branch_id: string; active: boolean }>(
      `SELECT id, branch_id, active FROM stock_location WHERE id = $1${lock ? ' FOR SHARE' : ''}`, [locationId])).rows[0];
    if (!location || location.branch_id !== auth.branchId) return null;
    const scope = await allowedLocationIds(db as Pool, auth);
    return scope && !scope.includes(location.id) ? null : location;
  }

  async dailyList(locationId: string, auth: AuthContext): Promise<DailyListItem[] | null> {
    const db = readerFor(this.pool);
    return (await this.scopedLocation(db, locationId, auth, false)) ? readDailyList(db, locationId) : null;
  }

  updateDailyList(input: DailyListUpdate, auth: AuthContext): Promise<DailyListItem[] | null> {
    return guarded(() => withTransaction(this.pool, async client => {
      // D-4: an Owner / Manager login (from its user row), whoever holds count.finalise; the guard repeats it.
      const actor = await readActor(client, auth, { lock: true });
      if (!LIST_ROLES.includes(actor.role)) {
        throw new AppError(403, 'COUNT_LIST_OWNER_MANAGER_ONLY', 'Only an Owner or a Manager keeps the daily count list');
      }
      const location = await this.scopedLocation(client, input.location_id, { ...auth, role: actor.role, kitchenLocationId: actor.kitchen_location_id }, true);
      if (!location) return null;
      if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', 'A daily count list is kept for an active location');
      const add = input.add ?? [];
      if (add.length > 0) {
        const rows = await lockItems(client, add, location.id);
        if (add.some(id => rows.find(r => r.id === id)?.branch_id !== auth.branchId)) {
          throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
        }
        const inactive = rows.filter(r => !r.active);
        if (inactive.length > 0) {
          throw new AppError(409, 'ITEM_INACTIVE', `Only active items go on the daily count list: ${inactive.map(r => r.item_name).join(', ')}`,
            { item_ids: inactive.map(r => r.id) });
        }
        // New rows, or rows taken off earlier put back (never deleted); a row already on the list is left as it is.
        await client.query(
          `INSERT INTO stock_count_daily_item (id, branch_id, location_id, item_id, created_by, updated_by)
           SELECT gen_random_uuid(), $1, $2, item_id, $3, $3 FROM unnest($4::uuid[]) AS t(item_id) ORDER BY item_id
           ON CONFLICT (location_id, item_id) DO UPDATE SET active = true, updated_by = EXCLUDED.updated_by
           WHERE NOT stock_count_daily_item.active`,
          [auth.branchId, location.id, actor.id, [...add].sort()],
        );
      }
      if (input.remove && input.remove.length > 0) {
        await client.query(
          `UPDATE stock_count_daily_item SET active = false, updated_by = $3
           WHERE location_id = $1 AND item_id = ANY($2::uuid[]) AND active`,
          [location.id, input.remove, actor.id],
        );
      }
      return readDailyList(client, location.id);
    }));
  }

  async closingDay(query: { from: string; to: string; location_id?: string | undefined; count_type?: 'DAILY' | 'SURPRISE' | undefined },
    auth: AuthContext): Promise<ClosingDay> {
    return readClosingDay(readerFor(this.pool), {
      branchId: auth.branchId, from: query.from, to: query.to, locationIds: query.location_id ? [query.location_id] : null,
      types: query.count_type ? [query.count_type] : null, allowedLocations: await allowedLocationIds(this.pool, auth),
    });
  }
}
