import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { isUniqueViolation } from '../../platform/pg-errors.js';
import type { StockRepository } from '../application/stock-repository.js';
import { likePattern, toPage, withoutCursorText, type Page } from '../domain/paging.js';
import type {
  MovementListQuery, NegativeStockBalance, OpeningStockInput, SavedStockAdjustment, SavedStockMovement, StockAdjustmentInput, StockBalance,
  StockMovement, StockMovementListRow, StockQuery,
} from '../domain/stock.js';
import {
  APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE, APPROVAL_ITEM_KITCHEN_STOCK_UP_ROLES,
} from '../domain/stock.js';
import { adjustmentNumber, isAdjustmentDecider } from '../domain/stock-adjustment.js';
import { readActor } from './actor-row.js';
import { deciderNotManager, insertAdjustment, lockAdjustment, postAdjustment, runAdjustment, seedReasons } from './stock-adjustment.js';
import { appendMovement } from './stock-audit.js';
import { readerFor, withTransaction } from './transaction.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { lockStockPair } from './pair-lock.js';

type MovementListRow = Omit<StockMovementListRow, 'created_at'> & { created_at: Date; created_at_text: string };

/** Ledger page query up to the cursor condition; dates are Asia/Karachi business days. */
const MOVEMENT_LIST_SELECT = `
  SELECT sm.id, sm.item_id, sm.location_id, sm.movement_type, sm.quantity_delta, sm.reason, sm.created_at,
         sm.created_at::text AS created_at_text, sm.ledger_seq::text AS ledger_seq,
         im.item_code, im.item_name, um.name AS base_uom, sl.name AS location_name,
         CASE WHEN sm.movement_type LIKE 'PRODUCTION%' THEN COALESCE(
           (SELECT pb.batch_number FROM production_batch pb WHERE pb.stock_movement_id = sm.id),
           (SELECT pb.batch_number FROM production_batch_line pl JOIN production_batch pb ON pb.id = pl.batch_id WHERE pl.stock_movement_id = sm.id),
           (SELECT pb.batch_number FROM production_batch_output po JOIN production_batch pb ON pb.id = po.batch_id WHERE po.stock_movement_id = sm.id))
         END AS batch_number,
         (SELECT we.wastage_number FROM wastage_line wl JOIN wastage_entry we ON we.id = wl.wastage_id
          WHERE wl.stock_movement_id = sm.id) AS wastage_number,
         (SELECT 'RT-' || lpad(pr.return_number::text, greatest(6, length(pr.return_number::text)), '0') FROM purchase_return_line prl JOIN purchase_return pr ON pr.id = prl.purchase_return_id
          WHERE prl.stock_movement_id = sm.id) AS return_number,
         (SELECT jsonb_build_object('id', sa.id, 'number', sa.adjustment_number::text, 'reason_name', ar.name, 'note', al.note)
          FROM stock_adjustment_posting ap JOIN stock_adjustment_line al ON al.id = ap.line_id JOIN stock_adjustment sa ON sa.id = al.adjustment_id
          JOIN stock_adjustment_reason ar ON ar.id = al.reason_id
          WHERE sm.movement_type = 'ADJUSTMENT' AND ap.stock_movement_id = sm.id) AS adjustment
  FROM stock_movement sm
  JOIN stock_location sl ON sl.id = sm.location_id
  JOIN item_master im ON im.id = sm.item_id
  JOIN uom_master um ON um.id = im.base_uom_id
  WHERE sl.branch_id = $1
    AND ($2::uuid IS NULL OR sm.item_id = $2) AND ($3::uuid IS NULL OR sm.location_id = $3)
    AND ($4::uuid[] IS NULL OR sm.location_id = ANY($4::uuid[]))
    AND ($5::text[] IS NULL OR sm.movement_type = ANY($5::text[]))
    AND ($6::date IS NULL OR sm.created_at >= ($6::date::timestamp AT TIME ZONE 'Asia/Karachi'))
    AND ($7::date IS NULL OR sm.created_at < (($7::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi'))
    AND ($8::text IS NULL OR im.item_name ILIKE $8 OR im.item_code ILIKE $8)`;

const openingExists = () => new AppError(409, 'OPENING_ALREADY_EXISTS',
  'Opening stock already exists for this item and location; use an adjustment to correct it');

/**
 * Validates branch ownership and active status of the item and location,
 * then takes the same per item+location advisory lock the database trigger
 * uses, so every check below runs serialised against concurrent writers.
 * Returns false when either reference is missing or in another branch.
 */
async function lockPair(client: PoolClient, itemId: string, locationId: string, auth: AuthContext): Promise<boolean> {
  // FOR SHARE: neither the location nor the item can be deactivated while a
  // movement is in flight. Location before item, the same order as receipts and transfers.
  const location = await client.query<{ branch_id: string; active: boolean }>(
    'SELECT branch_id, active FROM stock_location WHERE id = $1 FOR SHARE', [locationId],
  );
  const locationRow = location.rows[0];
  if (!locationRow || locationRow.branch_id !== auth.branchId) return false;
  // Kitchen users (if ever granted these actions) only reach their kitchen set (ADR-0019 D-02).
  const scope = await allowedLocationIds(client, auth);
  if (scope && !scope.includes(locationId)) return false;
  const item = await client.query<{ branch_id: string; active: boolean }>(
    'SELECT branch_id, active FROM item_master WHERE id = $1 FOR SHARE', [itemId],
  );
  const itemRow = item.rows[0];
  if (!itemRow || itemRow.branch_id !== auth.branchId) return false;
  if (!itemRow.active) throw new AppError(409, 'ITEM_INACTIVE', 'Stock cannot be recorded for an inactive item');
  if (!locationRow.active) throw new AppError(409, 'LOCATION_INACTIVE', 'Stock cannot be recorded in an inactive location');
  await lockStockPair(client, itemId, locationId);
  return true;
}

/**
 * Q-046 (ADR-0019 update 3): only an Owner or Manager may raise the stock of
 * an item that needs kitchen approval at a kitchen or its freezer (opening,
 * positive adjustment). Called under the pair lock, with the item row held
 * FOR SHARE, so the item's setting cannot change before commit. The
 * database refuses the same on the movement's audit row (backstop).
 */
async function refuseApprovalItemStockUpAtKitchen(client: PoolClient, itemId: string, locationId: string, auth: AuthContext): Promise<void> {
  if (APPROVAL_ITEM_KITCHEN_STOCK_UP_ROLES.includes(auth.role)) return;
  const result = await client.query<{ guarded: boolean }>(
    `SELECT im.needs_kitchen_approval AND inventory_kitchen_of($2::uuid) IS NOT NULL AS guarded
     FROM item_master im WHERE im.id = $1`,
    [itemId, locationId],
  );
  if (result.rows[0]?.guarded) {
    throw new AppError(403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY', APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE);
  }
}

/** The pair's balance right after `movement`, read under the pair lock in the same transaction. */
async function withBalance(client: PoolClient, movement: StockMovement): Promise<SavedStockMovement> {
  const result = await client.query<{ balance: string }>(
    'SELECT COALESCE(sum(quantity_delta), 0)::text AS balance FROM stock_movement WHERE item_id = $1 AND location_id = $2',
    [movement.item_id, movement.location_id],
  );
  return { ...movement, balance_after: result.rows[0]!.balance };
}

/** What already exists in the ledger for this item+location (called under the pair lock). */
async function history(client: PoolClient, itemId: string, locationId: string): Promise<{ opening: boolean; any: boolean }> {
  const result = await client.query<{ opening: boolean; any: boolean }>(
    `SELECT bool_or(movement_type = 'OPENING') AS opening, count(*) > 0 AS any
     FROM stock_movement WHERE item_id = $1 AND location_id = $2`,
    [itemId, locationId],
  );
  const row = result.rows[0];
  return { opening: row?.opening === true, any: row?.any === true };
}

/**
 * The (item, location) pairs below zero: the Minus stock list and the dashboard's count (DASH-1).
 * $1 = the branch, $2 = the caller's location set or NULL, $3 = item or NULL, $4 = location or NULL.
 */
export const NEGATIVE_PAIRS_SQL = `
         SELECT sm.item_id, sm.location_id
         FROM stock_movement sm
         WHERE sm.location_id = ANY(ARRAY(SELECT id FROM stock_location WHERE branch_id = $1))
           AND ($2::uuid[] IS NULL OR sm.location_id = ANY($2::uuid[]))
           AND ($3::uuid IS NULL OR sm.item_id = $3) AND ($4::uuid IS NULL OR sm.location_id = $4)
         GROUP BY sm.item_id, sm.location_id
         HAVING sum(sm.quantity_delta) < 0`;

export class PgStockRepository implements StockRepository {
  constructor(private readonly pool: Pool) {}

  async createOpening(input: OpeningStockInput, auth: AuthContext): Promise<SavedStockMovement | null> {
    try {
      return await withTransaction(this.pool, async (client) => {
        if (!await lockPair(client, input.item_id, input.location_id, auth)) return null;
        await refuseApprovalItemStockUpAtKitchen(client, input.item_id, input.location_id, auth);
        const existing = await history(client, input.item_id, input.location_id);
        if (existing.opening) throw openingExists();
        // S-05 (ADR-0009 O-07): a receipt may be the first stock; an opening
        // entry is then no longer allowed, because opening must come first.
        if (existing.any) {
          throw new AppError(409, 'STOCK_HISTORY_EXISTS', 'Opening stock must be the first entry; this item already has stock entries at this location');
        }
        return withBalance(client, await appendMovement(client, auth, input.item_id, input.location_id, 'OPENING', input.quantity));
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw openingExists();
      throw error;
    }
  }

  /**
   * Mahir 4.6 (contract 5 "Old POST /stock/adjustments stays"): a one-line stock adjustment document counted at once,
   * with the seeded reason OTHER ("Doosri wajah"), note = the free text, and the ledger text the free text exactly.
   * Only for an Owner / Manager user row (D-4: 403 ADJUSTMENT_DECIDER_NOT_MANAGER). Below zero and first stock as before
   * (D-1); Q-046 needs no check here any more: the writer is always an Owner or Manager.
   */
  async createAdjustment(input: StockAdjustmentInput, auth: AuthContext): Promise<SavedStockAdjustment | null> {
    return runAdjustment(this.pool, async (client) => {
      const actor = await readActor(client, auth, { lock: true });
      if (!isAdjustmentDecider(actor.role)) throw deciderNotManager();
      if (!await lockPair(client, input.item_id, input.location_id, auth)) return null;
      await seedReasons(client, auth.branchId);
      const other = (await client.query<{ id: string }>(
        `SELECT id FROM stock_adjustment_reason WHERE branch_id = $1 AND seed_code = 'OTHER'`, [auth.branchId])).rows[0]!.id;
      const down = input.quantity_delta.startsWith('-');
      const id = await insertAdjustment(client, auth, actor, {
        location_id: input.location_id,
        lines: [{ item_id: input.item_id, direction: down ? 'DOWN' : 'UP', quantity: down ? input.quantity_delta.slice(1) : input.quantity_delta,
          reason_id: other, note: input.reason }],
      }, null);
      await lockAdjustment(client, id);
      const [movement] = await postAdjustment(client, auth, actor, id, null, input.reason);
      const number = (await client.query<{ n: string }>('SELECT adjustment_number::text AS n FROM stock_adjustment WHERE id = $1', [id])).rows[0]!.n;
      return { ...await withBalance(client, movement!), adjustment_id: id, adjustment_number: adjustmentNumber(number) };
    });
  }

  async listBalances(query: StockQuery, auth: AuthContext): Promise<StockBalance[]> {
    // Audit 2026-12 B1 (Q2c): sum per item + location first (a hash aggregate
    // of narrow rows), then join the names to the few hundred pairs. Same rows
    // and order as before; no wide sort that spills to disk.
    const result = await readerFor(this.pool).query<StockBalance>(
      `WITH b AS (
         SELECT sm.item_id, sm.location_id, sum(sm.quantity_delta) AS quantity, COALESCE(max(sm.ledger_seq), 0) AS live_version
         FROM stock_movement sm
         WHERE sm.location_id = ANY(ARRAY(SELECT id FROM stock_location WHERE branch_id = $1))
           AND ($2::uuid IS NULL OR sm.item_id = $2) AND ($3::uuid IS NULL OR sm.location_id = $3)
           AND ($4::uuid[] IS NULL OR sm.location_id = ANY($4::uuid[]))
         GROUP BY sm.item_id, sm.location_id
       )
       SELECT b.item_id, im.item_code, im.item_name, um.name AS base_uom,
              b.location_id, sl.name AS location_name, b.quantity::text AS quantity, b.live_version::text AS live_version
       FROM b
       JOIN stock_location sl ON sl.id = b.location_id
       JOIN item_master im ON im.id = b.item_id
       JOIN uom_master um ON um.id = im.base_uom_id
       WHERE sl.branch_id = $1 AND im.branch_id = $1
       ORDER BY sl.name, im.item_name`,
      [auth.branchId, query.item_id ?? null, query.location_id ?? null, await allowedLocationIds(this.pool, auth)],
    );
    return result.rows;
  }

  async listNegativeBalances(auth: AuthContext, query: StockQuery = {}): Promise<NegativeStockBalance[]> {
    // Audit 2026-12 B1: find the pairs whose balance is below zero first (one
    // hash aggregate), then walk only those pairs' movements in ledger order
    // through the (location_id, item_id, created_at) index. The current run of
    // negative balances starts right after the last movement that left the
    // balance at zero or above. Same rows and order as the earlier
    // whole-ledger window query.
    const result = await readerFor(this.pool).query<Omit<NegativeStockBalance, 'negative_since' | 'last_movement'> & {
      negative_since: Date; last_id: string; last_type: StockMovement['movement_type']; last_delta: string; last_at: Date;
    }>(
      `WITH neg AS (${NEGATIVE_PAIRS_SQL}
       ), m AS (
         SELECT n.item_id, n.location_id, r.id, r.movement_type, r.quantity_delta, r.created_at, r.running, r.seq, r.ledger_seq
         FROM neg n
         CROSS JOIN LATERAL (
           SELECT x.id, x.movement_type, x.quantity_delta, x.created_at, x.ledger_seq,
                  sum(x.quantity_delta) OVER w AS running, row_number() OVER w AS seq
           FROM stock_movement x
           WHERE x.location_id = n.location_id AND x.item_id = n.item_id
           WINDOW w AS (ORDER BY x.created_at, x.id)
         ) r
       ), pair AS (
         SELECT item_id, location_id, max(seq) AS last_seq,
                COALESCE(max(seq) FILTER (WHERE running >= 0), 0) AS last_ok_seq, COALESCE(max(ledger_seq), 0) AS live_version
         FROM m GROUP BY item_id, location_id
       )
       SELECT p.item_id, im.item_code, im.item_name, um.name AS base_uom, p.location_id, sl.name AS location_name,
              last.running::text AS quantity, p.live_version::text AS live_version, first_neg.created_at AS negative_since,
              last.id AS last_id, last.movement_type AS last_type, last.quantity_delta::text AS last_delta, last.created_at AS last_at
       FROM pair p
       JOIN m last ON last.item_id = p.item_id AND last.location_id = p.location_id AND last.seq = p.last_seq
       JOIN m first_neg ON first_neg.item_id = p.item_id AND first_neg.location_id = p.location_id AND first_neg.seq = p.last_ok_seq + 1
       JOIN item_master im ON im.id = p.item_id
       JOIN uom_master um ON um.id = im.base_uom_id
       JOIN stock_location sl ON sl.id = p.location_id
       WHERE last.running < 0 AND sl.branch_id = $1 AND im.branch_id = $1
       ORDER BY first_neg.created_at, sl.name, im.item_name`,
      [auth.branchId, await allowedLocationIds(this.pool, auth), query.item_id ?? null, query.location_id ?? null],
    );
    return result.rows.map(({ negative_since, last_id, last_type, last_delta, last_at, ...balance }) => ({
      ...balance,
      negative_since: negative_since.toISOString(),
      last_movement: { id: last_id, movement_type: last_type, quantity_delta: last_delta, created_at: last_at.toISOString() },
    }));
  }

  async listMovements(query: MovementListQuery, auth: AuthContext): Promise<Page<StockMovementListRow>> {
    const reader = readerFor(this.pool);
    const want = query.limit + 1;
    // $1 branch, $2 item, $3 location, $4 kitchen set, $5 types, $6 from, $7 to, $8 search, $9.. cursor / limit.
    const filters = [
      auth.branchId, query.item_id ?? null, query.location_id ?? null, await allowedLocationIds(this.pool, auth),
      query.movement_type ?? null, query.date_from ?? null, query.date_to ?? null,
      query.search ? likePattern(query.search) : null,
    ];
    const rows: MovementListRow[] = [];
    const cursor = query.cursor;
    if (!cursor || cursor[0] === 's') {
      // Numbered rows: walk the ledger_seq indexes backwards (audit Q6b / Q6c).
      const numbered = await reader.query<MovementListRow>(
        `${MOVEMENT_LIST_SELECT}
         AND sm.ledger_seq IS NOT NULL AND ($9::bigint IS NULL OR sm.ledger_seq < $9::bigint)
         ORDER BY sm.ledger_seq DESC LIMIT $10`,
        [...filters, cursor ? cursor[1] : null, want],
      );
      rows.push(...numbered.rows);
    }
    if (rows.length < want) {
      // Rows from before ledger_seq existed (migration 202612090040) are older than all numbered rows.
      const legacy = await reader.query<MovementListRow>(
        `${MOVEMENT_LIST_SELECT}
         AND sm.ledger_seq IS NULL
         AND ($9::timestamptz IS NULL OR (sm.created_at, sm.id) < ($9::timestamptz, $10::uuid))
         ORDER BY sm.created_at DESC, sm.id DESC LIMIT $11`,
        [...filters, cursor?.[0] === 't' ? cursor[1] : null, cursor?.[0] === 't' ? cursor[2] : null, want - rows.length],
      );
      rows.push(...legacy.rows);
    }
    return toPage(
      rows, query.limit,
      row => (row.ledger_seq !== null ? ['s', row.ledger_seq] : ['t', row.created_at_text, row.id]),
      listRow => {
        const { created_at, ...row } = withoutCursorText(listRow);
        return {
          ...row, created_at: created_at.toISOString(),
          adjustment: row.adjustment === null ? null : { ...row.adjustment, number: adjustmentNumber(row.adjustment.number) },
        };
      },
    );
  }
}
