import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { StockCountRepository } from '../application/stock-count-repository.js';
import {
  COUNT_REASON_PREFIX,
  type PendingTransferIn, type StockCountEntriesInput, type StockCountFinaliseInput, type StockCountLineRecord,
  type StockCountListQuery, type StockCountMovementSince, type StockCountRecord, type StockCountSendBackInput,
  type StockCountStartInput, type StockCountSummary,
} from '../domain/stock-count.js';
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
  scope: StockCountRecord['scope']; status: StockCountRecord['status']; round: number; status_reason: string | null;
  recount_reason: string | null; note: string | null; started_by: string; started_by_name: string | null;
  submitted_by: string | null; submitted_by_name: string | null; submitted_at: Date | null;
  finalised_by: string | null; finalised_by_name: string | null; finalised_at: Date | null; created_at: Date; updated_at: Date; live_version: string;
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

const statusConflict = (header: HeaderRow, action: string) => new AppError(409, 'COUNT_STATUS_CONFLICT',
  `Stock count ${header.count_number} is ${header.status} and cannot be ${action}`);

const UNIQUE_VIOLATION = '23505';
function isOpenCountViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION
    && 'constraint' in error && error.constraint === 'stock_count_one_open_per_location';
}

/** Branch- and kitchen-scoped header; optionally row-locked (always the first lock of a count write, design 1.6). */
async function selectHeader(db: Queryable, id: string, auth: AuthContext, scope: string[] | null, lock: boolean): Promise<HeaderRow | null> {
  const result = await db.query<HeaderRow>(
    `SELECT sc.id, sc.count_number, sl.branch_id, sc.location_id, sl.name AS location_name, sc.scope, sc.status, sc.round,
            sc.status_reason, sc.recount_reason, sc.note, sc.started_by, us.display_name AS started_by_name,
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

type LineRow = Omit<StockCountLineRecord, 'counted_at' | 'result'> & {
  counted_at: Date | null; r_book_at_finalise: string | null; r_difference: string | null; r_adjustment: string | null; r_created_at: Date | null;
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
            r.adjustment_movement_id AS r_adjustment, r.created_at AS r_created_at
     FROM stock_count_line l
     JOIN item_master im ON im.id = l.item_id
     JOIN uom_master um ON um.id = im.base_uom_id
     LEFT JOIN app_user u ON u.id::text = l.counted_by
     LEFT JOIN stock_count_result r ON r.stock_count_line_id = l.id
     LEFT JOIN LATERAL (SELECT sum(quantity_delta) AS balance FROM stock_movement
                        WHERE item_id = l.item_id AND location_id = $2) b ON true
     LEFT JOIN LATERAL (SELECT sum(quantity_delta) AS moved, count(*) AS n FROM stock_movement
                        WHERE item_id = l.item_id AND location_id = $2 AND ledger_seq > l.ledger_seq_at_count) ms ON true
     LEFT JOIN LATERAL (SELECT count(DISTINCT t.id) AS n FROM stock_transfer t
                        JOIN stock_transfer_line tl ON tl.stock_transfer_id = t.id
                        WHERE t.status = 'SENT' AND t.to_location_id = $2 AND tl.item_id = l.item_id) p ON true
     WHERE l.stock_count_id = $1
     ORDER BY l.line_no`,
    [header.id, header.location_id, header.status],
  );
  return result.rows.map(({ counted_at, r_book_at_finalise, r_difference, r_adjustment, r_created_at, ...line }) => ({
    ...line,
    counted_at: iso(counted_at),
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

const advisoryLock = lockStockPair;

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
    return withTransaction(this.pool, async (client) => {
      const header = await selectHeader(client, id, auth, await allowedLocationIds(client, auth), true);
      if (!header) return null;
      markRecordLocked(client, 'COUNT', header.id);
      return work(client, header);
    });
  }

  async start(input: StockCountStartInput, auth: AuthContext): Promise<StockCountRecord | null> {
    try {
      return await withTransaction(this.pool, async (client) => {
        // Location FOR SHARE: it cannot be deactivated while the count starts.
        const location = await lockLocation(client, input.location_id);
        if (!location || location.branch_id !== auth.branchId) return null;
        const scope = await allowedLocationIds(client, auth);
        if (scope && !scope.includes(location.id)) return null;
        if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', 'A count cannot be started in an inactive location');
        const open = await openCount(client, location.id);
        if (open) throw alreadyOpen(open);

        let items: ItemRow[];
        if (input.item_ids) {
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
        await client.query(
          'INSERT INTO stock_count (id, location_id, scope, note, started_by) VALUES ($1, $2, $3, $4, $5)',
          [id, location.id, input.item_ids ? 'SELECTED' : 'ALL', input.note ?? null, auth.userId],
        );
        await insertLines(client, id, 1, items.map(i => i.id));
        // Live data: the new count is invisible to others until commit, as good as its lock.
        markRecordLocked(client, 'COUNT', id);
        const header = await refreshed(client, id, auth);
        await audit(client, auth, 'START', id, null, await snapshot(client, header));
        return liveRecord(client, auth, await record(client, header));
      });
    } catch (error) {
      // Two starts for the same location at the same moment: the unique index decides.
      if (isOpenCountViolation(error)) {
        const open = await openCount(this.pool, input.location_id);
        if (open) throw alreadyOpen(open);
      }
      throw error;
    }
  }

  async list(query: StockCountListQuery, auth: AuthContext): Promise<StockCountSummary[]> {
    const result = await readerFor(this.pool).query<Omit<StockCountSummary, 'created_at' | 'updated_at' | 'submitted_at' | 'finalised_at'> & {
      created_at: Date; updated_at: Date; submitted_at: Date | null; finalised_at: Date | null;
    }>(
      `SELECT sc.id, sc.count_number, sc.location_id, sl.name AS location_name, sc.scope, sc.status, sc.round,
              (SELECT count(*) FROM stock_count_line l WHERE l.stock_count_id = sc.id)::int AS line_count,
              (SELECT count(*) FROM stock_count_line l WHERE l.stock_count_id = sc.id AND l.counted_quantity IS NOT NULL)::int AS counted_line_count,
              sc.started_by, u.display_name AS started_by_name, sc.created_at, sc.updated_at, sc.submitted_at, sc.finalised_at,
              sc.live_version::text AS live_version
       FROM stock_count sc
       JOIN stock_location sl ON sl.id = sc.location_id
       LEFT JOIN app_user u ON u.id::text = sc.started_by
       WHERE sl.branch_id = $1 AND ($2::text IS NULL OR sc.status = $2) AND ($3::uuid IS NULL OR sc.location_id = $3)
         AND ($4::uuid[] IS NULL OR sc.location_id = ANY($4::uuid[]))
       ORDER BY sc.created_at DESC, sc.id`,
      [auth.branchId, query.status ?? null, query.location_id ?? null, await allowedLocationIds(this.pool, auth)],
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
                r.adjustment_movement_id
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
                   WHEN sc.id IS NOT NULL THEN 'COUNT' END AS document_type,
              COALESCE(t1.transfer_number, t2.transfer_number, gr.supplier_bill_no, sc.count_number) AS document_number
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
}
