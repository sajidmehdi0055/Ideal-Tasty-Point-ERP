import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { mapRaisedPrefix } from '../../platform/pg-errors.js';
import type { RepeatOrderRepository } from '../application/repeat-order-repository.js';
import type { LedgerRetry } from '../application/supplier-ledger-repository.js';
import {
  daysToMask, maskToDays, type BlockReason, type DLine, type Draft, type DraftState, type LineSkipReason, type OpenDraftCount, type RateSource,
  type RepeatDraftSkip, type RepeatOrderBoard, type RepeatOrderChange, type RepeatOrderCreate, type RepeatOrderLineInput, type RepeatOrderStatus,
  type RepeatOrderStop, type RLine, type ROrder, type ROrderDetail, type Today,
} from '../domain/repeat-order.js';
import type { PriceWho } from '../domain/supplier-price.js';
import { readActor } from './actor-row.js';
import { KARACHI_TODAY, ymd } from './pg-supplier-price-repository.js';
import { readerFor, withTransaction } from './transaction.js';

/**
 * Mahir parity slice 4.4 Part C (docs/engineering/mahir-4.4c-repeating-order-contract.md 2, 3, 4). Due days, draft
 * making, the draft's rate per line and its state come only from the migration's function and views
 * (inventory_make_repeat_drafts, repeat_order_current, repeat_order_draft_line, repeat_order_draft_state); every
 * estimate is summed by PostgreSQL. A write is insert-only: request lock → the first record of the same key → the acting
 * user's row → the order's lock (the guards') → the checks of contract 4 → the insert. The guards repeat the checks; the
 * database writes the audit rows.
 */
type Db = Pick<PoolClient, 'query'>;

const supplierNotFound = () => new AppError(404, 'SUPPLIER_NOT_FOUND', 'Supplier not found');
const supplierInactive = () => new AppError(409, 'SUPPLIER_INACTIVE', 'This supplier is switched off; its repeating order can only be stopped');
const orderExists = (id?: string) => new AppError(409, 'REPEAT_ORDER_EXISTS', 'This supplier already has a repeating order',
  id === undefined ? undefined : { repeat_order_id: id });
const orderNotFound = () => new AppError(404, 'REPEAT_ORDER_NOT_FOUND', 'Repeating order not found');
const orderChanged = (current: number) => new AppError(409, 'REPEAT_ORDER_CHANGED', 'The repeating order was changed meanwhile; look at it again',
  { current_version: current });
const orderStopped = () => new AppError(409, 'REPEAT_ORDER_STOPPED', 'This repeating order is stopped; make a new one to restart');
const packNotFound = (lineNo?: number) => new AppError(404, 'PACK_VARIANT_NOT_FOUND', 'Pack not found',
  lineNo === undefined ? undefined : { line_no: lineNo });
const packInactive = (lineNo?: number) => new AppError(409, 'PACK_INACTIVE', 'This item or pack is switched off; it cannot be on a repeating order',
  lineNo === undefined ? undefined : { line_no: lineNo });
const draftNotFound = () => new AppError(404, 'REPEAT_DRAFT_NOT_FOUND', 'Draft not found');
const draftDecided = (decision?: string | null, purchaseOrderId?: string | null) => new AppError(409, 'REPEAT_DRAFT_DECIDED',
  'This draft was already decided', decision === undefined ? undefined : { decision, purchase_order_id: purchaseOrderId ?? null });
const draftNotOpen = () => new AppError(409, 'REPEAT_DRAFT_NOT_OPEN', "Only today's draft of a running repeating order can be confirmed or skipped");
const supplierMismatch = () => new AppError(400, 'REPEAT_DRAFT_SUPPLIER_MISMATCH', "The purchase order must be for the draft's supplier");

/** The guards' message prefixes (migration 202612310410) as the API's errors; the raw text is never sent. */
const GUARD_ERRORS: Readonly<Record<string, (message: string) => AppError>> = {
  SUPPLIER_NOT_FOUND: supplierNotFound,
  SUPPLIER_INACTIVE: supplierInactive,
  REPEAT_ORDER_EXISTS: () => orderExists(),
  REPEAT_ORDER_NOT_FOUND: orderNotFound,
  REPEAT_ORDER_CHANGED: message => orderChanged(Number(/\(version (\d+) now\)/.exec(message)?.[1] ?? 0)),
  REPEAT_ORDER_STOPPED: orderStopped,
  PACK_VARIANT_NOT_FOUND: () => packNotFound(),
  PACK_INACTIVE: () => packInactive(),
  REPEAT_DRAFT_NOT_POSSIBLE: () => new AppError(409, 'REPEAT_DRAFT_NOT_POSSIBLE', 'No draft can be made today for this repeating order'),
  REPEAT_DRAFT_NOT_FOUND: draftNotFound,
  REPEAT_DRAFT_DECIDED: () => draftDecided(),
  REPEAT_DRAFT_NOT_OPEN: draftNotOpen,
  REPEAT_DRAFT_SUPPLIER_MISMATCH: supplierMismatch,
  ACTOR_INVALID: () => new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again'),
};
const mapRepeatGuard = (error: unknown): unknown => mapRaisedPrefix(error, GUARD_ERRORS);

const lockOrder = (db: Db, orderId: string) => db.query('SELECT inventory_lock_supplier_ledger($1)', [`repeat_order:${orderId}`]);
/** D-1: today's drafts of the branch, made before any read. */
const makeDrafts = (db: Db, branchId: string) => db.query('SELECT inventory_make_repeat_drafts($1)', [branchId]);
const todayOf = async (db: Db): Promise<string> => (await db.query<{ d: string }>(`SELECT ${ymd(KARACHI_TODAY)} AS d`)).rows[0]!.d;
const who = (name: string | null, role: string, at: Date): PriceWho => ({ name, role, at: at.toISOString() });

/* ---------- lines ---------- */

const LINE_LABELS = `im.id AS item_id, im.item_code, im.item_name, pv.id AS pack_id, b.id AS brand_id, b.name AS brand_name, pu.name AS uom_name,
  pv.conversion_factor::text AS conversion_factor`;
const lineJoins = (l: string) => `JOIN item_master im ON im.id = ${l}.item_id JOIN pack_variant pv ON pv.id = ${l}.pack_variant_id
  JOIN brand_master b ON b.id = pv.brand_id JOIN uom_master pu ON pu.id = pv.pack_uom_id`;
interface LineDbRow {
  line_no: number; item_id: string; item_code: string; item_name: string; pack_id: string; brand_id: string; brand_name: string; uom_name: string;
  conversion_factor: string; quantity: string; rate: string | null;
}
const toLine = (row: LineDbRow): RLine => ({
  line_no: row.line_no, item: { id: row.item_id, code: row.item_code, name: row.item_name },
  pack: { id: row.pack_id, brand: { id: row.brand_id, name: row.brand_name }, uom_name: row.uom_name, conversion_factor: row.conversion_factor },
  quantity: row.quantity, rate: row.rate,
});

/** The typed lines of versions of the branch, per version id. */
async function versionLines(db: Db, versionIds: string[], branchId: string): Promise<Map<string, RLine[]>> {
  const result = await db.query<LineDbRow & { version_id: string }>(
    `SELECT l.version_id, l.line_no, ${LINE_LABELS}, l.quantity::text AS quantity, l.rate::text AS rate
     FROM repeat_order_line l ${lineJoins('l')} WHERE l.version_id = ANY($1::uuid[]) AND l.branch_id = $2 ORDER BY l.version_id, l.line_no`,
    [versionIds, branchId],
  );
  const byVersion = new Map<string, RLine[]>(versionIds.map(id => [id, []]));
  for (const row of result.rows) byVersion.get(row.version_id)!.push(toLine(row));
  return byVersion;
}

/** D-4 / Part B D-7: the draft rate (agreed, else typed) only with `$agreed`; without it the typed rate alone. */
const draftRate = (agreed: string) => `CASE WHEN ${agreed} THEN dl.rate ELSE dl.typed_rate END`;

async function draftLines(db: Db, draftId: string, branchId: string, withAgreed: boolean): Promise<DLine[]> {
  const result = await db.query<LineDbRow & { rate_source: RateSource; skip_reason: LineSkipReason | null }>(
    `SELECT dl.line_no, ${LINE_LABELS}, dl.quantity::text AS quantity, (${draftRate('$3')})::text AS rate,
            CASE WHEN $3 THEN dl.rate_source WHEN dl.typed_rate IS NOT NULL THEN 'TYPED' ELSE 'NONE' END AS rate_source, dl.skip_reason
     FROM repeat_order_draft_line dl ${lineJoins('dl')}
     WHERE dl.draft_id = $1 AND dl.branch_id = $2 ORDER BY dl.line_no`,
    [draftId, branchId, withAgreed],
  );
  return result.rows.map(row => ({ ...toLine(row), rate_source: row.rate_source, skip_reason: row.skip_reason }));
}

/* ---------- drafts ---------- */

interface DraftDbRow {
  id: string; repeat_order_id: string; supplier_id: string; supplier_name: string; supplier_active: boolean; business_date: string; made_at: Date;
  state: DraftState; decision: 'CONFIRMED' | 'SKIPPED' | null; reason: string | null; purchase_order_id: string | null; po_number: string | null;
  decided_name: string | null; decided_role: string | null; decided_at: Date | null; item_count: number; estimate: string | null;
}

/** Drafts of the branch (`$1`) by `where` (more parameters from `$3`), today's open ones first; `$2` = withAgreed. */
async function draftRows(db: Db, branchId: string, withAgreed: boolean, where: string, params: unknown[]): Promise<Draft[]> {
  const result = await db.query<DraftDbRow>(
    `SELECT s.draft_id AS id, s.repeat_order_id, sm.id AS supplier_id, sm.name AS supplier_name, sm.active AS supplier_active,
            ${ymd('s.business_date')} AS business_date, s.created_at AS made_at, s.state, s.decision, s.reason, s.purchase_order_id, po.po_number,
            u.display_name AS decided_name, s.decided_role, s.decided_at, agg.item_count, agg.estimate
     FROM repeat_order_draft_state s
     JOIN supplier_master sm ON sm.id = s.supplier_id
     LEFT JOIN purchase_order po ON po.id = s.purchase_order_id
     LEFT JOIN app_user u ON u.id = s.decided_by
     CROSS JOIN LATERAL (
       SELECT count(*) FILTER (WHERE dl.skip_reason IS NULL)::int AS item_count,
              round(sum(dl.quantity * ${draftRate('$2')}) FILTER (WHERE dl.skip_reason IS NULL), 6)::text AS estimate
       FROM repeat_order_draft_line dl WHERE dl.draft_id = s.draft_id) agg
     WHERE s.branch_id = $1 AND ${where}
     ORDER BY (s.state = 'OPEN') DESC, lower(sm.name), sm.id, s.draft_id`,
    [branchId, withAgreed, ...params],
  );
  return result.rows.map(row => ({
    id: row.id, repeat_order_id: row.repeat_order_id,
    supplier: { id: row.supplier_id, name: row.supplier_name, active: row.supplier_active },
    business_date: row.business_date, made_at: row.made_at.toISOString(), state: row.state, item_count: row.item_count, estimate: row.estimate,
    decision: row.decision === null ? null : {
      decision: row.decision, reason: row.reason,
      purchase_order: row.purchase_order_id === null ? null : { id: row.purchase_order_id, po_number: row.po_number! },
      by: who(row.decided_name, row.decided_role!, row.decided_at!),
    },
  }));
}

async function draftOf(db: Db, draftId: string, branchId: string, withAgreed: boolean): Promise<Draft> {
  const [draft] = await draftRows(db, branchId, withAgreed, 's.draft_id = $3', [draftId]);
  if (!draft) throw draftNotFound();
  return { ...draft, lines: await draftLines(db, draftId, branchId, withAgreed) };
}

/* ---------- orders ---------- */

interface OrderDbRow {
  id: string; version_id: string; version_no: number; stopped: boolean; reason: string | null; days_mask: number; supplier_id: string;
  supplier_name: string; supplier_active: boolean; created_name: string | null; created_role: string; created_at: Date; changed_name: string | null;
  changed_role: string; changed_at: Date; estimate: string | null; today_draft: string | null; today_state: DraftState | null; block: string | null;
}

function todayOfOrder(row: OrderDbRow): Today {
  if (row.today_draft !== null) return { state: row.today_state!, block_reason: null, draft_id: row.today_draft };
  if (row.block === 'SUPPLIER_INACTIVE' || row.block === 'NO_ACTIVE_LINE') return { state: 'BLOCKED', block_reason: row.block as BlockReason, draft_id: null };
  return { state: 'NOT_DUE', block_reason: null, draft_id: null };
}

/** Orders of the branch with their current version, supplier name order; `id` = one order, `status` = running / stopped / all. */
async function orderRows(db: Db, branchId: string, filter: { id?: string; status?: RepeatOrderStatus }): Promise<ROrder[]> {
  const result = await db.query<OrderDbRow>(
    `WITH t AS (SELECT ${KARACHI_TODAY} AS today)
     SELECT c.repeat_order_id AS id, c.version_id, c.version_no, c.stopped, c.reason, c.days_mask, sm.id AS supplier_id, sm.name AS supplier_name,
            sm.active AS supplier_active, cu.display_name AS created_name, v1.created_role, c.created_at, chu.display_name AS changed_name,
            c.changed_role, c.changed_at,
            (SELECT round(sum(l.quantity * l.rate), 6)::text FROM repeat_order_line l WHERE l.version_id = c.version_id) AS estimate,
            ds.draft_id AS today_draft, ds.state AS today_state,
            CASE WHEN ds.draft_id IS NULL THEN inventory_repeat_order_block(c.repeat_order_id, t.today) END AS block
     FROM repeat_order_current c CROSS JOIN t
     JOIN supplier_master sm ON sm.id = c.supplier_id
     JOIN repeat_order_version v1 ON v1.repeat_order_id = c.repeat_order_id AND v1.version_no = 1
     LEFT JOIN app_user cu ON cu.id = c.created_by
     LEFT JOIN app_user chu ON chu.id = c.changed_by
     LEFT JOIN repeat_order_draft_state ds ON ds.repeat_order_id = c.repeat_order_id AND ds.business_date = t.today
     WHERE c.branch_id = $1 AND ($2::uuid IS NULL OR c.repeat_order_id = $2::uuid) AND ($3::text = 'ALL' OR c.stopped = ($3::text = 'STOPPED'))
     ORDER BY lower(sm.name), sm.id, c.repeat_order_id`,
    [branchId, filter.id ?? null, filter.status ?? 'ALL'],
  );
  const lines = await versionLines(db, result.rows.map(row => row.version_id), branchId);
  return result.rows.map(row => ({
    id: row.id, supplier: { id: row.supplier_id, name: row.supplier_name, active: row.supplier_active }, version_no: row.version_no,
    stopped: row.stopped, stop_reason: row.stopped ? row.reason : null, days: maskToDays(row.days_mask), lines: lines.get(row.version_id)!,
    estimate: row.estimate, today: todayOfOrder(row),
    created: who(row.created_name, row.created_role, row.created_at), changed: who(row.changed_name, row.changed_role, row.changed_at),
  }));
}

async function orderOf(db: Db, id: string, branchId: string): Promise<ROrder> {
  const [order] = await orderRows(db, branchId, { id });
  if (!order) throw orderNotFound();
  return order;
}

/* ---------- write checks ---------- */

/** Contract 4: every pack of an item of the branch (404, line_no) and active with its item (409, line_no); FOR SHARE while written. */
async function checkPacks(db: Db, lines: RepeatOrderLineInput[], branchId: string): Promise<void> {
  const result = await db.query<{ id: string; active: boolean }>(
    `SELECT pv.id, pv.active AND im.active AS active FROM pack_variant pv JOIN item_master im ON im.id = pv.item_id
     WHERE pv.id = ANY($1::uuid[]) AND im.branch_id = $2 ORDER BY pv.id FOR SHARE OF pv, im`,
    [lines.map(line => line.pack_variant_id), branchId],
  );
  const active = new Map(result.rows.map(row => [row.id, row.active]));
  lines.forEach((line, i) => { if (!active.has(line.pack_variant_id)) throw packNotFound(i + 1); });
  lines.forEach((line, i) => { if (!active.get(line.pack_variant_id)) throw packInactive(i + 1); });
}

async function supplierActive(db: Db, supplierId: string): Promise<boolean> {
  const row = (await db.query<{ active: boolean }>('SELECT active FROM supplier_master WHERE id = $1 FOR SHARE', [supplierId])).rows[0];
  if (!row) throw supplierNotFound();
  return row.active;
}

interface NewVersion { orderId: string; versionNo: number; stopped: boolean; days: number[]; reason: string | null; lines: RepeatOrderLineInput[] }

async function insertVersion(db: Db, version: NewVersion, actorId: string, retry: LedgerRetry, branchId: string): Promise<void> {
  const versionId = randomUUID();
  await db.query(
    `INSERT INTO repeat_order_version (id, repeat_order_id, branch_id, version_no, stopped, days_mask, reason, created_by, request_key, request_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [versionId, version.orderId, branchId, version.versionNo, version.stopped, daysToMask(version.days), version.reason, actorId, retry.key, retry.hash],
  );
  for (const [i, line] of version.lines.entries()) {
    await db.query(
      `INSERT INTO repeat_order_line (id, version_id, branch_id, line_no, pack_variant_id, quantity, rate) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), versionId, branchId, i + 1, line.pack_variant_id, line.quantity, line.rate ?? null],
    );
  }
}

/** Request lock, then the earlier record of the caller's key: its order (same body) or 409 IDEMPOTENCY_CONFLICT; null = new. */
async function replayedOrder(db: Db, retry: LedgerRetry, auth: AuthContext): Promise<string | null> {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [JSON.stringify(['repeat_order', auth.branchId, auth.userId, retry.key])]);
  const previous = (await db.query<{ repeat_order_id: string; request_hash: string }>(
    'SELECT repeat_order_id, request_hash FROM repeat_order_version WHERE branch_id = $1 AND created_by = $2 AND request_key = $3',
    [auth.branchId, auth.userId, retry.key])).rows[0];
  if (!previous) return null;
  assertSameRequest(previous.request_hash, retry.hash);
  return previous.repeat_order_id;
}

/** The current version of an order of the branch, under the order's lock; 404 / 409 STOPPED / 409 CHANGED. */
async function lockedCurrent(db: Db, orderId: string, expected: number, branchId: string): Promise<{ supplier_id: string }> {
  const order = (await db.query<{ supplier_id: string }>('SELECT supplier_id FROM repeat_order WHERE id = $1 AND branch_id = $2', [orderId, branchId])).rows[0];
  if (!order) throw orderNotFound();
  await lockOrder(db, orderId);
  const current = (await db.query<{ version_no: number; stopped: boolean }>(
    'SELECT version_no, stopped FROM repeat_order_current WHERE repeat_order_id = $1', [orderId])).rows[0]!;
  if (current.stopped) throw orderStopped();
  if (current.version_no !== expected) throw orderChanged(current.version_no);
  return order;
}

/* ---------- confirm (the PO create path, D-8) ---------- */

/**
 * Before a PO is created from draft `draftId`: the draft is of the branch (404), under its order's lock, still undecided
 * (409 REPEAT_DRAFT_DECIDED with the PO), open (409 REPEAT_DRAFT_NOT_OPEN) and of the PO's supplier (400). Runs in the
 * PO's transaction, so a second confirm waits here and then sees the first one's decision.
 */
export async function assertDraftConfirmable(db: Db, draftId: string, supplierId: string, auth: AuthContext): Promise<void> {
  const draft = (await db.query<{ repeat_order_id: string }>('SELECT repeat_order_id FROM repeat_order_draft WHERE id = $1 AND branch_id = $2',
    [draftId, auth.branchId])).rows[0];
  if (!draft) throw draftNotFound();
  await lockOrder(db, draft.repeat_order_id);
  const state = (await db.query<{ decision: string | null; purchase_order_id: string | null; state: DraftState; supplier_id: string }>(
    'SELECT decision, purchase_order_id, state, supplier_id FROM repeat_order_draft_state WHERE draft_id = $1', [draftId])).rows[0]!;
  if (state.decision !== null) throw draftDecided(state.decision, state.purchase_order_id);
  if (state.state !== 'OPEN') throw draftNotOpen();
  if (state.supplier_id !== supplierId.toLowerCase()) throw supplierMismatch();
}

/** The CONFIRMED decision, in the transaction that created PO `purchaseOrderId` (the guard insists on it). */
export async function recordDraftConfirmed(db: Db, draftId: string, purchaseOrderId: string, auth: AuthContext): Promise<void> {
  try {
    await db.query(
      `INSERT INTO repeat_order_draft_decision (draft_id, branch_id, decision, purchase_order_id, created_by) VALUES ($1, $2, 'CONFIRMED', $3, $4)`,
      [draftId, auth.branchId, purchaseOrderId, auth.userId],
    );
  } catch (error) {
    throw mapRepeatGuard(error);
  }
}

/* ---------- repository ---------- */

export class PgRepeatOrderRepository implements RepeatOrderRepository {
  constructor(private readonly pool: Pool) {}

  async board(status: RepeatOrderStatus, withAgreed: boolean, auth: AuthContext): Promise<RepeatOrderBoard> {
    const db = readerFor(this.pool);
    await makeDrafts(db, auth.branchId);
    const today = await todayOf(db);
    return {
      today,
      drafts: await draftRows(db, auth.branchId, withAgreed, 's.business_date = $3::date', [today]),
      orders: await orderRows(db, auth.branchId, { status }),
    };
  }

  async openCount(auth: AuthContext): Promise<OpenDraftCount> {
    const db = readerFor(this.pool);
    await makeDrafts(db, auth.branchId);
    const row = (await db.query<{ today: string; open: number }>(
      `SELECT ${ymd(KARACHI_TODAY)} AS today, count(*) FILTER (WHERE s.state = 'OPEN')::int AS open
       FROM (SELECT 1) one LEFT JOIN repeat_order_draft_state s ON s.branch_id = $1 AND s.business_date = ${KARACHI_TODAY}`,
      [auth.branchId])).rows[0]!;
    return { today: row.today, open: row.open };
  }

  async get(id: string, auth: AuthContext): Promise<ROrderDetail> {
    const db = readerFor(this.pool);
    await makeDrafts(db, auth.branchId);
    const order = await orderOf(db, id, auth.branchId);
    const versions = (await db.query<{ id: string; version_no: number; stopped: boolean; days_mask: number; reason: string | null; name: string | null;
      created_role: string; created_at: Date }>(
      `SELECT v.id, v.version_no, v.stopped, v.days_mask, v.reason, u.display_name AS name, v.created_role, v.created_at
       FROM repeat_order_version v LEFT JOIN app_user u ON u.id = v.created_by
       WHERE v.repeat_order_id = $1 AND v.branch_id = $2 ORDER BY v.version_no DESC`, [id, auth.branchId])).rows;
    const lines = await versionLines(db, versions.map(v => v.id), auth.branchId);
    return {
      ...order,
      versions: versions.map(v => ({
        version_no: v.version_no, stopped: v.stopped, days: maskToDays(v.days_mask), reason: v.reason, lines: lines.get(v.id)!,
        created: who(v.name, v.created_role, v.created_at),
      })),
    };
  }

  async create(input: RepeatOrderCreate, retry: LedgerRetry, auth: AuthContext): Promise<ROrder> {
    return this.write(async client => {
      const replayed = await replayedOrder(client, retry, auth);
      if (replayed !== null) return replayed;
      const actor = await readActor(client, auth, { lock: true });
      const active = await supplierActive(client, input.supplier_id);
      await client.query('SELECT inventory_lock_supplier_ledger($1)', [`repeat_order_supplier:${auth.branchId}:${input.supplier_id}`]);
      if (!active) throw supplierInactive();
      const running = (await client.query<{ repeat_order_id: string }>(
        'SELECT repeat_order_id FROM repeat_order_current WHERE branch_id = $1 AND supplier_id = $2 AND NOT stopped', [auth.branchId, input.supplier_id])).rows[0];
      if (running) throw orderExists(running.repeat_order_id);
      await checkPacks(client, input.lines, auth.branchId);
      const orderId = randomUUID();
      await client.query('INSERT INTO repeat_order (id, branch_id, supplier_id, created_by) VALUES ($1, $2, $3, $4)',
        [orderId, auth.branchId, input.supplier_id, actor.id]);
      await insertVersion(client, { orderId, versionNo: 1, stopped: false, days: input.days, reason: null, lines: input.lines }, actor.id, retry, auth.branchId);
      return orderId;
    }, auth);
  }

  async change(id: string, input: RepeatOrderChange, retry: LedgerRetry, auth: AuthContext): Promise<ROrder> {
    return this.write(async client => {
      const replayed = await replayedOrder(client, retry, auth);
      if (replayed !== null) return replayed;
      const actor = await readActor(client, auth, { lock: true });
      const order = await lockedCurrent(client, id, input.expected_version, auth.branchId);
      if (!await supplierActive(client, order.supplier_id)) throw supplierInactive();
      await checkPacks(client, input.lines, auth.branchId);
      await insertVersion(client, { orderId: id, versionNo: input.expected_version + 1, stopped: false, days: input.days, reason: null, lines: input.lines },
        actor.id, retry, auth.branchId);
      return id;
    }, auth);
  }

  async stop(id: string, input: RepeatOrderStop, retry: LedgerRetry, auth: AuthContext): Promise<ROrder> {
    return this.write(async client => {
      const replayed = await replayedOrder(client, retry, auth);
      if (replayed !== null) return replayed;
      const actor = await readActor(client, auth, { lock: true });
      await lockedCurrent(client, id, input.expected_version, auth.branchId);
      await insertVersion(client, { orderId: id, versionNo: input.expected_version + 1, stopped: true, days: [], reason: input.reason ?? null, lines: [] },
        actor.id, retry, auth.branchId);
      return id;
    }, auth);
  }

  async draft(draftId: string, withAgreed: boolean, auth: AuthContext): Promise<Draft> {
    const db = readerFor(this.pool);
    await makeDrafts(db, auth.branchId);
    return draftOf(db, draftId, auth.branchId, withAgreed);
  }

  async skip(draftId: string, input: RepeatDraftSkip, withAgreed: boolean, auth: AuthContext): Promise<Draft> {
    try {
      return await withTransaction(this.pool, async client => {
        const draft = (await client.query<{ repeat_order_id: string }>('SELECT repeat_order_id FROM repeat_order_draft WHERE id = $1 AND branch_id = $2',
          [draftId, auth.branchId])).rows[0];
        if (!draft) throw draftNotFound();
        const actor = await readActor(client, auth, { lock: true });
        await lockOrder(client, draft.repeat_order_id);
        const state = (await client.query<{ decision: string | null; purchase_order_id: string | null; reason: string | null; decided_by: string | null;
          state: DraftState }>(
          'SELECT decision, purchase_order_id, reason, decided_by, state FROM repeat_order_draft_state WHERE draft_id = $1', [draftId])).rows[0]!;
        const reason = input.reason ?? null;
        if (state.decision === 'SKIPPED' && state.decided_by === actor.id && state.reason === reason) return draftOf(client, draftId, auth.branchId, withAgreed);
        if (state.decision !== null) throw draftDecided(state.decision, state.purchase_order_id);
        if (state.state !== 'OPEN') throw draftNotOpen();
        await client.query(
          `INSERT INTO repeat_order_draft_decision (draft_id, branch_id, decision, reason, created_by) VALUES ($1, $2, 'SKIPPED', $3, $4)`,
          [draftId, auth.branchId, reason, actor.id],
        );
        return draftOf(client, draftId, auth.branchId, withAgreed);
      });
    } catch (error) {
      throw mapRepeatGuard(error);
    }
  }

  /** One version write: `work` returns the order id; the answer is a read after the commit (so with today's draft, D-1). */
  private async write(work: (client: PoolClient) => Promise<string>, auth: AuthContext): Promise<ROrder> {
    let id: string;
    try {
      id = await withTransaction(this.pool, work);
    } catch (error) {
      throw mapRepeatGuard(error);
    }
    const db = readerFor(this.pool);
    await makeDrafts(db, auth.branchId);
    return orderOf(db, id, auth.branchId);
  }
}
