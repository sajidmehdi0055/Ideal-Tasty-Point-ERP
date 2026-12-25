import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { fieldOf, UNIQUE_VIOLATION } from '../../platform/pg-errors.js';
import type { RetryIdentity } from '../application/recipe-repository.js';
import {
  adjustmentNumber, isAdjustmentDecider, ledgerText,
  type AdjustmentAccess, type AdjustmentCreate, type AdjustmentDirection, type AdjustmentDocument, type AdjustmentDocumentLine, type AdjustmentFilters,
  type AdjustmentStatus,
} from '../domain/stock-adjustment.js';
import type { StockMovement } from '../domain/stock.js';
import { withActorRole, type ActorRow } from './actor-row.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { lockStockPairs } from './pair-lock.js';
import { sessionIdOf } from './recipe-audit.js';
import { appendMovement } from './stock-audit.js';
import { withRetriedTransaction } from './transaction.js';

/**
 * Mahir 4.6 stock adjustment on PostgreSQL (docs/engineering/mahir-4.6-adjustment-contract.md 4 "Write order"): the
 * document writer and the approval, shared by the new routes (pg-stock-adjustment-repository.ts) and the old
 * POST /stock/adjustments (pg-stock-repository.ts), and the document read. The API takes each lock first and answers
 * the clean errors; the database triggers of migration 202612310450 repeat every rule and stamp every number,
 * quantity and Rs figure.
 */
type Db = Pick<PoolClient, 'query'>;

const RAISED = 'P0001';
const CHECK_VIOLATION = '23514';

export const adjustmentNotFound = () => new AppError(404, 'ADJUSTMENT_NOT_FOUND', 'Stock adjustment not found');
const locationNotFound = () => new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
const locationInactive = () => new AppError(409, 'LOCATION_INACTIVE', 'This location is switched off');
const itemInactive = (lineNos?: number[]) => new AppError(409, 'ITEM_INACTIVE', 'A stock item of this adjustment is switched off',
  lineNos ? { line_nos: lineNos } : undefined);
const packInvalid = (lineNos?: number[]) => new AppError(409, 'ADJUSTMENT_PACK_INVALID', 'The pack is not an active pack of this item',
  lineNos ? { line_nos: lineNos } : undefined);
const reasonClosed = (lineNos?: number[]) => new AppError(409, 'ADJUSTMENT_REASON_CLOSED', 'This reason is closed for new adjustments',
  lineNos ? { line_nos: lineNos } : undefined);
const reasonDirection = (lineNos?: number[]) => new AppError(409, 'ADJUSTMENT_REASON_DIRECTION', 'This reason is not for this direction',
  lineNos ? { line_nos: lineNos } : undefined);
const noteRequired = (lineNos?: number[]) => new AppError(409, 'ADJUSTMENT_NOTE_REQUIRED', 'This reason needs a note',
  lineNos ? { line_nos: lineNos } : undefined);
const negativeBalance = (lineNos?: number[]) => new AppError(409, 'NEGATIVE_BALANCE', 'This adjustment would make the stock balance negative',
  lineNos ? { line_nos: lineNos } : undefined);
const openingRequired = (lineNos?: number[]) => new AppError(409, 'OPENING_REQUIRED',
  'Record opening stock or a receipt for this item and location before adjusting it', lineNos ? { line_nos: lineNos } : undefined);
export const alreadyDecided = (current?: AdjustmentDocument) => new AppError(409, 'ADJUSTMENT_ALREADY_DECIDED',
  'This stock adjustment was already approved or rejected', current ? { current } : undefined);
export const deciderNotManager = () => new AppError(403, 'ADJUSTMENT_DECIDER_NOT_MANAGER',
  'Only an Owner or Manager makes a stock adjustment count, or rejects it');
const tooSmall = () => new AppError(400, 'VALIDATION_ERROR', 'The quantity is below 0.000001 of the base unit');

/** The guards' message prefixes (migration 202612310450) and the ledger trigger's two refusals as the API's errors; the raw text is never sent. */
const GUARD_ERRORS: Readonly<Record<string, () => AppError>> = {
  ACTOR_INVALID: () => new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again'),
  LOCATION_INACTIVE: locationInactive,
  ITEM_INACTIVE: itemInactive,
  ADJUSTMENT_NOT_YOUR_KITCHEN: locationNotFound,
  ADJUSTMENT_NOT_A_STORE: locationNotFound,
  ADJUSTMENT_PACK_INVALID: packInvalid,
  ADJUSTMENT_REASON_CLOSED: reasonClosed,
  ADJUSTMENT_REASON_DIRECTION: reasonDirection,
  ADJUSTMENT_NOTE_REQUIRED: noteRequired,
  ADJUSTMENT_QUANTITY_TOO_SMALL: tooSmall,
  ADJUSTMENT_ALREADY_DECIDED: alreadyDecided,
  ADJUSTMENT_DECIDER_NOT_MANAGER: deciderNotManager,
  // The API always writes a posting's movement in the same transaction; these two answer a caller that reaches the database another way.
  ADJUSTMENT_POSTING_OLD_MOVEMENT: () => new AppError(409, 'ADJUSTMENT_POSTING_OLD_MOVEMENT',
    'A stock adjustment counts only through a new ledger row written with it'),
  ADJUSTMENT_POSTING_COUNT_MOVEMENT: () => new AppError(409, 'ADJUSTMENT_POSTING_COUNT_MOVEMENT',
    "A stock count's ledger row is never the posting of a stock adjustment"),
  ADJUSTMENT_REASON_OWNER_ONLY: () => new AppError(403, 'FORBIDDEN', 'Only an Owner changes the adjustment reasons'),
  ADJUSTMENT_REASON_IN_USE: () => new AppError(409, 'ADJUSTMENT_REASON_IN_USE',
    'An adjustment already uses this reason: its name, direction and note rule stay; close it and add a new one'),
  ADJUSTMENT_REASON_OTHER_FIXED: () => new AppError(409, 'ADJUSTMENT_REASON_OTHER_FIXED', '"Doosri wajah" stays for both directions with a note'),
};

export function mapAdjustmentGuard(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const code = fieldOf(error, 'code');
  const constraint = fieldOf(error, 'constraint') ?? '';
  if (code === UNIQUE_VIOLATION && constraint === 'stock_adjustment_reason_name_unique') {
    return new AppError(409, 'ADJUSTMENT_REASON_NAME_TAKEN', 'This branch already has a reason with this name');
  }
  if (code === CHECK_VIOLATION && constraint === 'stock_adjustment_reason_not_count') {
    return new AppError(400, 'RESERVED_REASON', 'Names starting with "Stock count CNT-" are kept for the stock count');
  }
  if (code === CHECK_VIOLATION && ['stock_adjustment_line_note_check', 'stock_adjustment_reason_name_check'].includes(constraint)) {
    return new AppError(400, 'VALIDATION_ERROR', 'The text has a hidden or special character; please retype it.');
  }
  if (code !== RAISED) return error;
  const message = fieldOf(error, 'message') ?? '';
  if (message.startsWith('Stock balance cannot go below zero')) return negativeBalance();
  if (message.startsWith('An adjustment requires an existing opening')) return openingRequired();
  const prefix = /^([A-Z_]+):/.exec(message)?.[1];
  return prefix !== undefined && Object.hasOwn(GUARD_ERRORS, prefix) ? GUARD_ERRORS[prefix]!() : error;
}

/** Retried once: the same Idempotency-Key raced on its unique constraint (the second attempt finds the stored record). */
const keyRaced = (error: unknown) => fieldOf(error, 'code') === UNIQUE_VIOLATION
  && ['stock_adjustment_request_unique', 'stock_adjustment_decision_request_unique'].includes(fieldOf(error, 'constraint') ?? '');

/** One write transaction of this slice: deadlock retries, one retry of a raced key, the guards' errors mapped. */
export async function runAdjustment<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await withRetriedTransaction(pool, work);
    } catch (error) {
      if (attempt === 0 && keyRaced(error)) continue;
      throw mapAdjustmentGuard(error);
    }
  }
}

/** The kitchen set of a Kitchen login (from its user row); null for every other role. */
export function adjustmentScope(db: Db, auth: AuthContext, actor: ActorRow): Promise<string[] | null> {
  return allowedLocationIds(db as Pool, { ...auth, role: actor.role, kitchenLocationId: actor.kitchen_location_id });
}

/** The 13 starting reasons of the branch, written once by the database (idempotent); nothing is called once they exist. */
export async function seedReasons(db: Db, branchId: string): Promise<void> {
  const seeded = (await db.query('SELECT 1 FROM stock_adjustment_reason WHERE branch_id = $1 AND seed_code IS NOT NULL LIMIT 1', [branchId])).rows[0];
  if (!seeded) await db.query('SELECT inventory_seed_adjustment_reasons($1)', [branchId]);
}

const lineNosOf = <T extends { line_no: number }>(lines: readonly T[], failing: (line: T) => boolean) => lines.filter(failing).map(line => line.line_no);

/**
 * Create (contract 4): after the caller's row (the caller locked it) -> D-5 place -> location FOR SHARE -> items,
 * packs and reasons FOR SHARE (id order) -> header -> lines in line order. Returns the new document's id; the
 * caller continues with postAdjustment (at once) or the notification.
 */
export async function insertAdjustment(client: PoolClient, auth: AuthContext, actor: ActorRow, input: AdjustmentCreate, retry: RetryIdentity | null): Promise<string> {
  const scope = await adjustmentScope(client, auth, actor);
  if (scope !== null && !scope.includes(input.location_id)) throw locationNotFound();
  const location = (await client.query<{ branch_id: string; active: boolean; in_kitchen: boolean }>(
    'SELECT branch_id, active, inventory_kitchen_of(id) IS NOT NULL AS in_kitchen FROM stock_location WHERE id = $1 FOR SHARE', [input.location_id],
  )).rows[0];
  if (!location || location.branch_id !== auth.branchId) throw locationNotFound();
  // PKQ-200: a Store Keeper writes only at a store (not a kitchen, not a kitchen's freezer).
  if (actor.role === 'STORE_KEEPER' && location.in_kitchen) throw locationNotFound();
  if (!location.active) throw locationInactive();
  const lines = input.lines.map((line, index) => ({ ...line, line_no: index + 1, id: randomUUID() }));

  const items = new Map((await client.query<{ id: string; branch_id: string; active: boolean }>(
    'SELECT id, branch_id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [[...new Set(lines.map(line => line.item_id))]],
  )).rows.map(row => [row.id, row]));
  const unknownItems = lineNosOf(lines, line => items.get(line.item_id)?.branch_id !== auth.branchId);
  if (unknownItems.length > 0) throw new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found', { line_nos: unknownItems });
  const inactive = lineNosOf(lines, line => !items.get(line.item_id)!.active);
  if (inactive.length > 0) throw itemInactive(inactive);

  const packIds = [...new Set(lines.flatMap(line => (line.pack_variant_id ? [line.pack_variant_id] : [])))];
  if (packIds.length > 0) {
    const packs = new Map((await client.query<{ id: string; item_id: string; active: boolean }>(
      'SELECT id, item_id, active FROM pack_variant WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [packIds],
    )).rows.map(row => [row.id, row]));
    const badPacks = lineNosOf(lines, line => {
      const pack = line.pack_variant_id ? packs.get(line.pack_variant_id) : undefined;
      return Boolean(line.pack_variant_id) && (!pack || pack.item_id !== line.item_id || !pack.active);
    });
    if (badPacks.length > 0) throw packInvalid(badPacks);
  }

  const reasons = new Map((await client.query<{ id: string; branch_id: string; active: boolean; direction: string; note_required: boolean }>(
    'SELECT id, branch_id, active, direction, note_required FROM stock_adjustment_reason WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
    [[...new Set(lines.map(line => line.reason_id))]],
  )).rows.map(row => [row.id, row]));
  const unknownReasons = lineNosOf(lines, line => reasons.get(line.reason_id)?.branch_id !== auth.branchId);
  if (unknownReasons.length > 0) throw new AppError(404, 'ADJUSTMENT_REASON_NOT_FOUND', 'Adjustment reason not found', { line_nos: unknownReasons });
  const closed = lineNosOf(lines, line => !reasons.get(line.reason_id)!.active);
  if (closed.length > 0) throw reasonClosed(closed);
  const wrongWay = lineNosOf(lines, line => !['BOTH', line.direction].includes(reasons.get(line.reason_id)!.direction));
  if (wrongWay.length > 0) throw reasonDirection(wrongWay);
  const noNote = lineNosOf(lines, line => reasons.get(line.reason_id)!.note_required && line.note === null);
  if (noNote.length > 0) throw noteRequired(noNote);

  const id = randomUUID();
  // Number, role, time and business date are stamped by the database.
  await client.query(
    `INSERT INTO stock_adjustment (id, branch_id, location_id, line_count, created_by, session_id, request_key, request_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, auth.branchId, input.location_id, lines.length, actor.id, sessionIdOf(auth), retry?.key ?? null, retry?.hash ?? null],
  );
  // One statement, the rows in line order (unnest keeps array order); conversion factor and base quantity are stamped by the database.
  await client.query(
    `INSERT INTO stock_adjustment_line (id, branch_id, adjustment_id, line_no, item_id, pack_variant_id, direction, quantity, reason_id, note)
     SELECT x.id, $1, $2, x.line_no, x.item_id, x.pack_variant_id, x.direction, x.quantity, x.reason_id, x.note
     FROM unnest($3::uuid[], $4::smallint[], $5::uuid[], $6::uuid[], $7::text[], $8::numeric[], $9::uuid[], $10::text[])
       AS x(id, line_no, item_id, pack_variant_id, direction, quantity, reason_id, note)
     ORDER BY x.line_no`,
    [auth.branchId, id, lines.map(line => line.id), lines.map(line => line.line_no), lines.map(line => line.item_id),
      lines.map(line => line.pack_variant_id ?? null), lines.map(line => line.direction), lines.map(line => line.quantity),
      lines.map(line => line.reason_id), lines.map(line => line.note)],
  );
  return id;
}

/** The document lock of the database triggers (same key): orders parallel decisions; held until commit. */
export const lockAdjustment = (db: Db, id: string) => db.query("SELECT pg_advisory_xact_lock(hashtextextended('stock-adjustment:' || $1::text, 0))", [id]);

interface LineStock { line_no: number; has_history: boolean; negative: boolean; stock_now: string; stock_after: string }

/**
 * Per line, in line order: the item's balance at the document's location now and after this line (lines of one item
 * add up), whether the pair has stock history, and D-1's refusal (a DOWN line that ends below zero). NUMERIC in PostgreSQL.
 */
async function lineStock(db: Db, adjustmentId: string): Promise<LineStock[]> {
  return (await db.query<LineStock>(
    `SELECT l.line_no::int AS line_no, b.has_history, trim_scale(b.balance)::text AS stock_now,
            trim_scale(b.balance + sum(CASE l.direction WHEN 'DOWN' THEN -l.quantity_base ELSE l.quantity_base END)
              OVER (PARTITION BY l.item_id ORDER BY l.line_no))::text AS stock_after,
            l.direction = 'DOWN' AND b.balance + sum(CASE l.direction WHEN 'DOWN' THEN -l.quantity_base ELSE l.quantity_base END)
              OVER (PARTITION BY l.item_id ORDER BY l.line_no) < 0 AS negative
     FROM stock_adjustment_line l
     JOIN stock_adjustment a ON a.id = l.adjustment_id
     CROSS JOIN LATERAL (SELECT COALESCE(sum(sm.quantity_delta), 0) AS balance, count(*) > 0 AS has_history
                         FROM stock_movement sm WHERE sm.item_id = l.item_id AND sm.location_id = a.location_id) b
     WHERE l.adjustment_id = $1
     ORDER BY l.line_no`, [adjustmentId],
  )).rows;
}

/**
 * Approve (contract 4), on a document whose lock the caller holds and that has no decision: the decider's role ->
 * location FOR SHARE -> items FOR SHARE (id order) -> pair locks (item order) -> D-1 on every line -> per line in
 * line order the ADJUSTMENT movement, its audit (actor = decider) and the posting -> the decision row. `text`: the
 * ledger text of the old endpoint's single line (its free text, exactly); else D-8.
 */
export async function postAdjustment(client: PoolClient, auth: AuthContext, actor: ActorRow, id: string, retry: RetryIdentity | null,
  text?: string): Promise<StockMovement[]> {
  if (!isAdjustmentDecider(actor.role)) throw deciderNotManager();
  const location = (await client.query<{ id: string; active: boolean }>(
    'SELECT sl.id, sl.active FROM stock_location sl WHERE sl.id = (SELECT location_id FROM stock_adjustment WHERE id = $1) FOR SHARE OF sl', [id],
  )).rows[0]!;
  if (!location.active) throw locationInactive();
  const lines = (await client.query<{ id: string; line_no: number; item_id: string; direction: AdjustmentDirection; quantity_base: string;
    reason_name: string; note: string | null }>(
    `SELECT l.id, l.line_no::int AS line_no, l.item_id, l.direction, l.quantity_base::text AS quantity_base, r.name AS reason_name, l.note
     FROM stock_adjustment_line l JOIN stock_adjustment_reason r ON r.id = l.reason_id WHERE l.adjustment_id = $1 ORDER BY l.line_no`, [id],
  )).rows;
  const itemIds = [...new Set(lines.map(line => line.item_id))];
  const active = new Map((await client.query<{ id: string; active: boolean }>(
    'SELECT id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [itemIds],
  )).rows.map(row => [row.id, row.active]));
  const inactive = lineNosOf(lines, line => !active.get(line.item_id));
  if (inactive.length > 0) throw itemInactive(inactive);
  await lockStockPairs(client, itemIds.map(itemId => ({ itemId, locationId: location.id })));
  const stock = await lineStock(client, id);
  const noHistory = lineNosOf(stock, line => !line.has_history);
  if (noHistory.length > 0) throw openingRequired(noHistory);
  const below = lineNosOf(stock, line => line.negative);
  if (below.length > 0) throw negativeBalance(below);
  const decider = withActorRole(auth, actor);
  const movements: StockMovement[] = [];
  for (const line of lines) {
    const movement = await appendMovement(client, decider, line.item_id, location.id, 'ADJUSTMENT',
      line.direction === 'DOWN' ? `-${line.quantity_base}` : line.quantity_base, text ?? ledgerText(line.reason_name, line.note));
    // Unit cost, value and the balance after are stamped by the database.
    await client.query('INSERT INTO stock_adjustment_posting (line_id, stock_movement_id) VALUES ($1, $2)', [line.id, movement.id]);
    movements.push(movement);
  }
  await insertDecision(client, auth, actor, id, 'APPROVED', null, retry);
  return movements;
}

export async function insertDecision(client: Db, auth: AuthContext, actor: ActorRow, id: string, decision: 'APPROVED' | 'REJECTED', reason: string | null,
  retry: RetryIdentity | null): Promise<void> {
  await client.query(
    `INSERT INTO stock_adjustment_decision (id, branch_id, adjustment_id, decision, reason, decided_by, session_id, request_key, request_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [randomUUID(), auth.branchId, id, decision, reason, actor.id, sessionIdOf(auth), retry?.key ?? null, retry?.hash ?? null],
  );
}

/* ---------- reads ---------- */

/** The (at, id) sort key of a row: UTC text with microseconds, fixed width (the cursor shape). */
export const AT_KEY = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'`;
export const STATUS_SQL = `CASE WHEN d.adjustment_id IS NULL THEN 'PENDING' WHEN d.decision = 'APPROVED' THEN 'POSTED' ELSE 'REJECTED' END`;
/** D-2: stored at posting; a line that is not posted shows quantity × today's unit cost (average, else default price). */
export const LINE_VALUE_SQL = `CASE WHEN p.line_id IS NOT NULL THEN p.value ELSE round(l.quantity_base * COALESCE(ic.avg_cost, im.default_price), 2) END`;
export const LINE_UNIT_SQL = `CASE WHEN l.pack_variant_id IS NULL THEN bu.name ELSE pu.name || ' of ' || trim_scale(l.conversion_factor)::text || ' ' || bu.name END`;
/** The joins of a line `l` for its names, posting `p` and cost `ic`. */
export const LINE_JOINS = `
  JOIN item_master im ON im.id = l.item_id
  JOIN uom_master bu ON bu.id = l.base_uom_id
  LEFT JOIN pack_variant pv ON pv.id = l.pack_variant_id
  LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
  JOIN stock_adjustment_reason r ON r.id = l.reason_id
  LEFT JOIN stock_adjustment_posting p ON p.line_id = l.id
  LEFT JOIN item_cost ic ON ic.item_id = l.item_id`;

interface HeaderRow {
  id: string; adjustment_number: string; status: AdjustmentStatus; location_id: string; location_name: string; created_at: Date; at_key: string;
  business_date: string; created_by: string; created_by_name: string; created_role: string; decided_by: string | null; decided_by_name: string | null;
  decided_role: string | null; decided_at: Date | null; decision_reason: string | null; total_down: string | null; total_up: string | null;
}
interface LineRow {
  adjustment_id: string; line_no: number; item_id: string; item_code: string; item_name: string; unit: string; base_unit: string;
  direction: AdjustmentDirection; quantity: string; quantity_base: string; reason_id: string; reason_name: string; note: string | null;
  value: string | null; posted: boolean; balance_after: string | null;
}

export interface DocumentQuery {
  id?: string;
  filters?: AdjustmentFilters;
  /** The kitchen set of a Kitchen login; null = the whole branch. */
  scope: string[] | null;
  cursor?: [string, string] | undefined;
  limit: number;
}

/** Documents of the branch, newest first by (created_at, id), each with its cursor key; at most `limit` rows. */
export async function readDocuments(db: Db, branchId: string, query: DocumentQuery, actor: ActorRow, access: AdjustmentAccess):
Promise<{ key: [string, string]; row: AdjustmentDocument }[]> {
  if (query.scope !== null && query.scope.length === 0) return [];
  const filters = query.filters ?? {};
  const headers = (await db.query<HeaderRow>(
    `SELECT a.id, a.adjustment_number::text AS adjustment_number, ${STATUS_SQL} AS status, a.location_id, sl.name AS location_name, a.created_at,
            ${AT_KEY('a.created_at')} AS at_key, a.business_date::text AS business_date, a.created_by, cu.display_name AS created_by_name, a.created_role,
            d.decided_by, du.display_name AS decided_by_name, d.decided_role, d.decided_at, d.reason AS decision_reason, t.total_down, t.total_up
     FROM stock_adjustment a
     JOIN stock_location sl ON sl.id = a.location_id
     JOIN app_user cu ON cu.id = a.created_by
     LEFT JOIN stock_adjustment_decision d ON d.adjustment_id = a.id
     LEFT JOIN app_user du ON du.id = d.decided_by
     LEFT JOIN LATERAL (
       SELECT sum(v.value) FILTER (WHERE v.direction = 'DOWN')::numeric(14,2)::text AS total_down,
              sum(v.value) FILTER (WHERE v.direction = 'UP')::numeric(14,2)::text AS total_up
       FROM (SELECT l.direction, ${LINE_VALUE_SQL} AS value FROM stock_adjustment_line l ${LINE_JOINS} WHERE l.adjustment_id = a.id) v
       WHERE $13::boolean) t ON true
     WHERE a.branch_id = $1 AND ($2::uuid IS NULL OR a.location_id = $2) AND ($3::uuid[] IS NULL OR a.location_id = ANY($3::uuid[]))
       AND ($4::date IS NULL OR a.business_date >= $4) AND ($5::date IS NULL OR a.business_date <= $5)
       AND ($6::text IS NULL OR ${STATUS_SQL} = $6)
       AND ($7::uuid IS NULL OR EXISTS (SELECT 1 FROM stock_adjustment_line fl WHERE fl.adjustment_id = a.id AND fl.reason_id = $7))
       AND ($8::uuid IS NULL OR EXISTS (SELECT 1 FROM stock_adjustment_line fl WHERE fl.adjustment_id = a.id AND fl.item_id = $8))
       AND ($9::timestamptz IS NULL OR (a.created_at, a.id) < ($9::timestamptz, $10::uuid))
       AND ($11::uuid IS NULL OR a.id = $11)
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT $12`,
    [branchId, filters.location_id ?? null, query.scope, filters.date_from ?? null, filters.date_to ?? null, filters.status ?? null,
      filters.reason_id ?? null, filters.item_id ?? null, query.cursor?.[0] ?? null, query.cursor?.[1] ?? null, query.id ?? null, query.limit,
      access.canSeeCost],
  )).rows;
  if (headers.length === 0) return [];
  const lines = (await db.query<LineRow>(
    `SELECT l.adjustment_id, l.line_no::int AS line_no, l.item_id, im.item_code, im.item_name, ${LINE_UNIT_SQL} AS unit, bu.name AS base_unit, l.direction,
            trim_scale(l.quantity)::text AS quantity, trim_scale(l.quantity_base)::text AS quantity_base, l.reason_id, r.name AS reason_name, l.note,
            (${LINE_VALUE_SQL})::numeric(14,2)::text AS value, p.line_id IS NOT NULL AS posted, trim_scale(p.balance_after)::text AS balance_after
     FROM stock_adjustment_line l ${LINE_JOINS}
     WHERE l.adjustment_id = ANY($1::uuid[])
     ORDER BY l.adjustment_id, l.line_no`, [headers.map(header => header.id)],
  )).rows;
  const byDocument = new Map<string, AdjustmentDocumentLine[]>();
  for (const line of lines) {
    const list = byDocument.get(line.adjustment_id) ?? [];
    list.push({
      line_no: line.line_no, item: { id: line.item_id, code: line.item_code, name: line.item_name }, unit: line.unit, base_unit: line.base_unit,
      direction: line.direction, quantity: line.quantity, quantity_base: line.quantity_base, reason: { id: line.reason_id, name: line.reason_name },
      note: line.note,
      ...(access.canSeeCost ? { value: line.value, value_estimated: !line.posted } : {}),
      ...(access.canSeeStock && line.posted ? { balance_after: line.balance_after } : {}),
    });
    byDocument.set(line.adjustment_id, list);
  }
  return headers.map(header => ({
    key: [header.at_key, header.id] as [string, string],
    row: {
      id: header.id, number: adjustmentNumber(header.adjustment_number), status: header.status,
      location: { id: header.location_id, name: header.location_name }, created_at: header.created_at.toISOString(), business_date: header.business_date,
      created_by: { id: header.created_by, name: header.created_by_name, role: header.created_role },
      decision: header.decided_by === null ? null : {
        decided_by: { id: header.decided_by, name: header.decided_by_name ?? '', role: header.decided_role ?? '' },
        decided_at: header.decided_at!.toISOString(), reason: header.decision_reason,
      },
      can_decide: header.status === 'PENDING' && access.holdsAdjust && isAdjustmentDecider(actor.role),
      lines: byDocument.get(header.id) ?? [],
      ...(access.canSeeCost ? { total_down: header.total_down, total_up: header.total_up } : {}),
    },
  }));
}

/** One document in the caller's view (Kitchen: its kitchen set), a PENDING one with stock now / after for stock.view holders; null = 404. */
export async function readDocument(db: Db, id: string, auth: AuthContext, actor: ActorRow, access: AdjustmentAccess): Promise<AdjustmentDocument | null> {
  const found = (await readDocuments(db, auth.branchId, { id, scope: await adjustmentScope(db, auth, actor), limit: 1 }, actor, access))[0]?.row;
  if (!found) return null;
  if (found.status !== 'PENDING' || !access.canSeeStock) return found;
  const stock = new Map((await lineStock(db, id)).map(line => [line.line_no, line]));
  return { ...found, lines: found.lines.map(line => ({ ...line, stock_now: stock.get(line.line_no)!.stock_now, stock_after: stock.get(line.line_no)!.stock_after })) };
}
