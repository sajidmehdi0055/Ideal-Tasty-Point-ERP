import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { StockTransferRepository } from '../application/stock-transfer-repository.js';
import type {
  NegativeStockLine, NegativeStockWarningLine, StockTransfer, StockTransferInput, StockTransferLine, StockTransferListQuery, StockTransferReceiveInput,
  StockTransferSummary,
} from '../domain/stock-transfer.js';
import type { StockMovement } from '../domain/stock.js';
import { appendStockMovementAudit } from './stock-audit.js';
import { appendStockTransferAudit, type NegativeStockConfirmation } from './stock-transfer-audit.js';
import { withTransaction } from './transaction.js';
import { allowedLocationIds } from './kitchen-scope.js';

type Queryable = Pool | PoolClient;
type HeaderRow = Omit<StockTransfer, 'created_at' | 'updated_at' | 'lines'> & { created_at: Date; updated_at: Date };
type SummaryRow = Omit<StockTransferSummary, 'created_at' | 'updated_at'> & { created_at: Date; updated_at: Date };
type MovementRow = Omit<StockMovement, 'created_at'> & { created_at: Date };

const HEADER_COLUMNS = `st.id, st.transfer_number, sl.branch_id, st.from_location_id, st.to_location_id,
  st.status, st.status_reason, st.created_at, st.updated_at`;

const statusConflict = (header: HeaderRow, action: string) => new AppError(409, 'TRANSFER_STATUS_CONFLICT',
  `Transfer ${header.transfer_number} is ${header.status} and cannot be ${action}`);

function isoHeader<T extends { created_at: Date; updated_at: Date }>(row: T) {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

const advisoryLock = (client: PoolClient, itemId: string, locationId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))", [itemId, locationId]);

/**
 * Takes the per item+location advisory locks in one global order (item, then
 * location), the order every transfer writer uses, so a receive that also
 * writes at the source cannot deadlock with a send or another receive.
 */
async function lockPairs(client: PoolClient, pairs: { itemId: string; locationId: string }[]): Promise<void> {
  const keys = [...new Map(pairs.map(p => [`${p.itemId}:${p.locationId}`, p])).values()]
    .sort((a, b) => (a.itemId === b.itemId ? (a.locationId < b.locationId ? -1 : 1) : (a.itemId < b.itemId ? -1 : 1)));
  for (const pair of keys) await advisoryLock(client, pair.itemId, pair.locationId);
}

interface OutgoingLine { lineNo: number; itemId: string; quantity: string }
interface BalanceCheck extends NegativeStockLine { has_entry: boolean; negative: boolean }

/**
 * Current balance and balance after taking `quantity` out of `locationId` for
 * each line, in PostgreSQL NUMERIC (never JS floats). Called under the pair locks.
 */
async function outgoingBalances(client: PoolClient, locationId: string, lines: OutgoingLine[]): Promise<BalanceCheck[]> {
  const result = await client.query<BalanceCheck>(
    `SELECT t.line_no::int AS line_no, t.item_id::text AS item_id, im.item_code, im.item_name, um.name AS base_uom,
            sl.id::text AS location_id, sl.name AS location_name,
            b.item_id IS NOT NULL AS has_entry,
            COALESCE(b.balance, 0)::text AS current_balance,
            (COALESCE(b.balance, 0) - t.q::numeric)::text AS balance_after,
            COALESCE(b.balance, 0) - t.q::numeric < 0 AS negative
     FROM unnest($2::int[], $3::uuid[], $4::text[]) WITH ORDINALITY AS t(line_no, item_id, q, n)
     JOIN item_master im ON im.id = t.item_id
     JOIN uom_master um ON um.id = im.base_uom_id
     JOIN stock_location sl ON sl.id = $1
     LEFT JOIN (SELECT item_id, sum(quantity_delta) AS balance FROM stock_movement
                WHERE location_id = $1 AND item_id = ANY($3::uuid[]) GROUP BY item_id) b ON b.item_id = t.item_id
     ORDER BY t.n`,
    [locationId, lines.map(l => l.lineNo), lines.map(l => l.itemId), lines.map(l => l.quantity)],
  );
  return result.rows;
}

const warningLine = (c: BalanceCheck): NegativeStockLine => ({
  line_no: c.line_no, item_id: c.item_id, item_code: c.item_code, item_name: c.item_name, base_uom: c.base_uom,
  location_id: c.location_id, location_name: c.location_name, current_balance: c.current_balance, balance_after: c.balance_after,
});

/** The warning line for the caller: balances only with `stock.view` (security review 2026-12-09). */
function warningFor(line: NegativeStockLine, auth: AuthContext): NegativeStockWarningLine {
  if (hasPermission(auth, 'stock.view')) return line;
  const { current_balance: _current, balance_after: _after, ...rest } = line;
  void _current;
  void _after;
  return { ...rest, will_go_negative: true };
}

/**
 * ADR-0018 D-02: without confirmNegative, a line that would leave a balance
 * below zero stops the request with 409 STOCK_WILL_GO_NEGATIVE (nothing is
 * written: the caller's transaction rolls back). With it, returns what the
 * audit row records (always with the balances); null when no line goes below zero.
 */
function confirmNegative(checks: BalanceCheck[], confirmed: boolean | undefined, auth: AuthContext): NegativeStockConfirmation | null {
  const negative = checks.filter(c => c.negative).map(warningLine);
  if (negative.length === 0) return null;
  if (confirmed !== true) {
    const places = [...new Set(negative.map(l => l.location_name))].join(', ');
    throw new AppError(409, 'STOCK_WILL_GO_NEGATIVE',
      `Stock at ${places} will go below zero; send again with confirmNegative: true to save anyway`,
      { lines: negative.map(line => warningFor(line, auth)) });
  }
  return { confirmed_by: auth.userId, confirmed_role: auth.role, lines: negative };
}

/**
 * Branch-scoped header (branch inherited from the source location); optionally
 * row-locked. `scope` (Kitchen users, ADR-0019 D-02): only a transfer whose
 * destination is in the kitchen set is found; null = no limit.
 */
async function selectHeader(
  client: Queryable, id: string, branchId: string, lock: boolean, scope: string[] | null = null,
): Promise<HeaderRow | null> {
  const result = await client.query<HeaderRow>(
    `SELECT ${HEADER_COLUMNS} FROM stock_transfer st JOIN stock_location sl ON sl.id = st.from_location_id
     WHERE st.id = $1 AND sl.branch_id = $2 AND ($3::uuid[] IS NULL OR st.to_location_id = ANY($3::uuid[]))${lock ? ' FOR UPDATE OF st' : ''}`,
    [id, branchId, scope],
  );
  return result.rows[0] ?? null;
}

async function loadLines(client: Queryable, transferId: string): Promise<StockTransferLine[]> {
  const result = await client.query<StockTransferLine>(
    `SELECT l.id, l.line_no, l.item_id, l.sent_quantity, l.out_movement_id,
            s.received_quantity, s.variance_quantity, s.variance_reason,
            CASE WHEN s.kind = 'RECEIVE' THEN s.movement_id END AS in_movement_id,
            CASE WHEN s.kind = 'CANCEL' THEN s.movement_id END AS return_movement_id,
            s.excess_quantity, s.excess_movement_id
     FROM stock_transfer_line l LEFT JOIN stock_transfer_settlement s ON s.stock_transfer_line_id = l.id
     WHERE l.stock_transfer_id = $1 ORDER BY l.line_no`,
    [transferId],
  );
  return result.rows;
}

async function detail(client: Queryable, header: HeaderRow): Promise<StockTransfer> {
  return { ...isoHeader(header), lines: await loadLines(client, header.id) };
}

async function insertMovement(
  client: PoolClient, auth: AuthContext, itemId: string, locationId: string,
  type: 'TRANSFER_OUT' | 'TRANSFER_IN' | 'TRANSFER_RETURN' | 'TRANSFER_EXCESS_OUT', quantityDelta: string,
): Promise<StockMovement> {
  const result = await client.query<MovementRow>(
    `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason)
     VALUES ($1, $2, $3, $4, $5::numeric, NULL)
     RETURNING id, item_id, location_id, movement_type, quantity_delta, reason, created_at`,
    [randomUUID(), itemId, locationId, type, quantityDelta],
  );
  const row = result.rows[0];
  if (!row) throw new Error('Stock movement insert did not return a record');
  const movement: StockMovement = { ...row, created_at: row.created_at.toISOString() };
  await appendStockMovementAudit(client, auth, movement);
  return movement;
}

interface Settlement {
  received: string | null;
  variance: string | null;
  reason: string | null;
  movementId: string | null;
  excess?: string | null;
  excessMovementId?: string | null;
}

async function insertSettlement(client: PoolClient, lineId: string, kind: 'RECEIVE' | 'CANCEL', s: Settlement): Promise<void> {
  await client.query(
    `INSERT INTO stock_transfer_settlement
       (id, stock_transfer_line_id, kind, received_quantity, variance_quantity, variance_reason, movement_id,
        excess_quantity, excess_movement_id)
     VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6, $7, $8::numeric, $9)`,
    [randomUUID(), lineId, kind, s.received, s.variance, s.reason, s.movementId, s.excess ?? null, s.excessMovementId ?? null],
  );
}

async function finish(client: PoolClient, id: string, status: 'RECEIVED' | 'CANCELLED', reason: string | null): Promise<void> {
  await client.query(
    'UPDATE stock_transfer SET status = $2, status_reason = $3, updated_at = clock_timestamp() WHERE id = $1',
    [id, status, reason],
  );
}

export class PgStockTransferRepository implements StockTransferRepository {
  constructor(private readonly pool: Pool) {}

  async send(input: StockTransferInput, auth: AuthContext): Promise<StockTransfer | null> {
    return withTransaction(this.pool, async (client) => {
      // 1. Branch ownership first (404 before any other signal, nothing leaked).
      // FOR SHARE: neither location can be deactivated while this send is in flight.
      const locations = await client.query<{ id: string; branch_id: string; active: boolean }>(
        'SELECT id, branch_id, active FROM stock_location WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
        [[input.from_location_id, input.to_location_id]],
      );
      const locationById = new Map(locations.rows.map(r => [r.id, r]));
      const from = locationById.get(input.from_location_id);
      const to = locationById.get(input.to_location_id);
      if (!from || !to || from.branch_id !== auth.branchId || to.branch_id !== auth.branchId) return null;
      // A Kitchen user (if ever granted transfer.send) sends only from their kitchen set (ADR-0019 D-02).
      const scope = await allowedLocationIds(client, auth);
      if (scope && !scope.includes(from.id)) return null;
      const itemIds = [...new Set(input.lines.map(l => l.item_id))].sort();
      // FOR SHARE (in id order, after the location): an item cannot be deactivated while this send is in flight.
      const items = await client.query<{ id: string; branch_id: string; active: boolean }>(
        'SELECT id, branch_id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [itemIds],
      );
      const itemById = new Map(items.rows.map(r => [r.id, r]));
      if (itemIds.some(id => itemById.get(id)?.branch_id !== auth.branchId)) return null;

      // 2. Status checks (ADR-0011 A-02).
      if (!from.active) throw new AppError(409, 'LOCATION_INACTIVE', 'Stock cannot be sent from an inactive location');
      if (!to.active) throw new AppError(409, 'LOCATION_INACTIVE', 'Stock cannot be sent to an inactive location');
      input.lines.forEach((line, i) => {
        if (!itemById.get(line.item_id)?.active) throw new AppError(409, 'ITEM_INACTIVE', `lines[${i}]: item is inactive`);
      });

      // 3. Serialise with every other writer of these item+source pairs (same
      // advisory lock as S-04/S-05 and the ledger trigger), in a fixed order,
      // then check the source ledger (ADR-0018 D-01 / D-02).
      await lockPairs(client, itemIds.map(itemId => ({ itemId, locationId: input.from_location_id })));
      const checks = await outgoingBalances(client, input.from_location_id,
        input.lines.map((l, i) => ({ lineNo: i + 1, itemId: l.item_id, quantity: l.quantity })));
      checks.forEach((check, i) => {
        if (!check.has_entry) {
          throw new AppError(409, 'NO_STOCK_RECORD', `lines[${i}]: Enter opening stock for this item at this location first`,
            { lines: [{ line_no: check.line_no, item_id: check.item_id, location_id: check.location_id }] });
        }
      });
      const confirmation = confirmNegative(checks, input.confirmNegative, auth);

      // 4. Header, then per line: TRANSFER_OUT movement (audited) + line.
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO stock_transfer (id, from_location_id, to_location_id) VALUES ($1, $2, $3) RETURNING id',
        [randomUUID(), input.from_location_id, input.to_location_id],
      );
      const transferId = inserted.rows[0]!.id;
      for (const [i, line] of input.lines.entries()) {
        const movement = await insertMovement(client, auth, line.item_id, input.from_location_id, 'TRANSFER_OUT', `-${line.quantity}`);
        await client.query(
          `INSERT INTO stock_transfer_line (id, stock_transfer_id, line_no, item_id, sent_quantity, out_movement_id)
           VALUES ($1, $2, $3, $4, $5::numeric, $6)`,
          [randomUUID(), transferId, i + 1, line.item_id, line.quantity, movement.id],
        );
      }
      const header = await selectHeader(client, transferId, auth.branchId, false);
      const transfer = await detail(client, header!);
      await appendStockTransferAudit(client, auth, 'CREATE', null, transfer, confirmation);
      return transfer;
    });
  }

  async receive(id: string, input: StockTransferReceiveInput, auth: AuthContext): Promise<StockTransfer | null> {
    return withTransaction(this.pool, async (client) => {
      // Row lock first: a concurrent receive/cancel of this transfer waits here.
      const scope = await allowedLocationIds(client, auth);
      const header = await selectHeader(client, id, auth.branchId, true, scope);
      if (!header) return null;
      if (header.status !== 'SENT') throw statusConflict(header, 'received');
      const before = await detail(client, header);

      const inputById = new Map(input.lines.map(l => [l.line_id, l]));
      if (input.lines.length !== before.lines.length || before.lines.some(l => !inputById.has(l.id))) {
        throw new AppError(400, 'RECEIVE_LINES_MISMATCH', 'lines must list every line of the transfer exactly once');
      }
      const ordered = before.lines.map(l => ({ line: l, entry: inputById.get(l.id)! }));
      // ADR-0018 D-01: more than sent is allowed; the extra leaves the source.
      const quantities = await client.query<{ variance: string; excess: string; differs: boolean; positive: boolean; has_excess: boolean }>(
        `SELECT GREATEST(s::numeric - r::numeric, 0)::text AS variance, GREATEST(r::numeric - s::numeric, 0)::text AS excess,
                r::numeric <> s::numeric AS differs, r::numeric > 0 AS positive, r::numeric > s::numeric AS has_excess
         FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t(r, s, n) ORDER BY n`,
        [ordered.map(o => o.entry.received_quantity), ordered.map(o => o.line.sent_quantity)],
      );
      ordered.forEach(({ line, entry }, i) => {
        const q = quantities.rows[i]!;
        const ref = `line ${line.line_no}`;
        if (q.differs && entry.variance_reason === undefined) {
          throw new AppError(400, 'VARIANCE_REASON_REQUIRED', `${ref}: variance_reason is required when the received quantity differs from the sent quantity`);
        }
        if (!q.differs && entry.variance_reason !== undefined) {
          throw new AppError(400, 'VARIANCE_REASON_NOT_ALLOWED', `${ref}: variance_reason is only allowed when the received quantity differs from the sent quantity`);
        }
      });
      // Receiving more than was sent needs transfer.receive_excess (ADR-0018 addition, security review 2026-12-09).
      if (quantities.rows.some(q => q.has_excess) && !hasPermission(auth, 'transfer.receive_excess')) {
        throw new AppError(403, 'EXCESS_NOT_ALLOWED',
          'Receiving more than was sent needs a Manager; enter the quantity sent and report the difference');
      }
      const excessLines = ordered.flatMap(({ line }, i) => (quantities.rows[i]!.has_excess
        ? [{ lineNo: line.line_no, itemId: line.item_id, quantity: quantities.rows[i]!.excess }] : []));

      await client.query('SELECT 1 FROM stock_location WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
        [[header.from_location_id, header.to_location_id]]);
      await lockPairs(client, [
        ...ordered.map(({ line }) => ({ itemId: line.item_id, locationId: header.to_location_id })),
        ...excessLines.map(l => ({ itemId: l.itemId, locationId: header.from_location_id })),
      ]);
      const confirmation = excessLines.length > 0
        ? confirmNegative(await outgoingBalances(client, header.from_location_id, excessLines), input.confirmNegative, auth)
        : null;
      for (const [i, { line, entry }] of ordered.entries()) {
        const q = quantities.rows[i]!;
        const movement = q.positive
          ? await insertMovement(client, auth, line.item_id, header.to_location_id, 'TRANSFER_IN', entry.received_quantity)
          : null;
        const excessMovement = q.has_excess
          ? await insertMovement(client, auth, line.item_id, header.from_location_id, 'TRANSFER_EXCESS_OUT', `-${q.excess}`)
          : null;
        await insertSettlement(client, line.id, 'RECEIVE', {
          received: entry.received_quantity, variance: q.variance, reason: q.differs ? entry.variance_reason! : null,
          movementId: movement?.id ?? null, excess: excessMovement ? q.excess : null, excessMovementId: excessMovement?.id ?? null,
        });
      }
      await finish(client, id, 'RECEIVED', null);
      const after = await detail(client, (await selectHeader(client, id, auth.branchId, false))!);
      await appendStockTransferAudit(client, auth, 'RECEIVE', before, after, confirmation);
      return after;
    });
  }

  async cancel(id: string, reason: string, auth: AuthContext): Promise<StockTransfer | null> {
    return withTransaction(this.pool, async (client) => {
      const header = await selectHeader(client, id, auth.branchId, true, await allowedLocationIds(client, auth));
      if (!header) return null;
      if (header.status !== 'SENT') throw statusConflict(header, 'cancelled');
      const before = await detail(client, header);
      await client.query('SELECT 1 FROM stock_location WHERE id = $1 FOR SHARE', [header.from_location_id]);
      await lockPairs(client, before.lines.map(l => ({ itemId: l.item_id, locationId: header.from_location_id })));
      for (const line of before.lines) {
        const movement = await insertMovement(client, auth, line.item_id, header.from_location_id, 'TRANSFER_RETURN', line.sent_quantity);
        await insertSettlement(client, line.id, 'CANCEL', { received: null, variance: null, reason: null, movementId: movement.id });
      }
      await finish(client, id, 'CANCELLED', reason);
      const after = await detail(client, (await selectHeader(client, id, auth.branchId, false))!);
      await appendStockTransferAudit(client, auth, 'CANCEL', before, after);
      return after;
    });
  }

  async list(query: StockTransferListQuery, auth: AuthContext): Promise<StockTransferSummary[]> {
    const result = await this.pool.query<SummaryRow>(
      `SELECT st.id, st.transfer_number, st.from_location_id, sl.name AS from_location_name,
              st.to_location_id, tl.name AS to_location_name, st.status,
              (SELECT count(*) FROM stock_transfer_line l WHERE l.stock_transfer_id = st.id)::int AS line_count,
              st.created_at, st.updated_at
       FROM stock_transfer st
       JOIN stock_location sl ON sl.id = st.from_location_id
       JOIN stock_location tl ON tl.id = st.to_location_id
       WHERE sl.branch_id = $1 AND tl.branch_id = $1 AND ($2::text IS NULL OR st.status = $2)
         AND ($3::uuid[] IS NULL OR st.to_location_id = ANY($3::uuid[]))
       ORDER BY st.created_at DESC, st.id`,
      [auth.branchId, query.status ?? null, await allowedLocationIds(this.pool, auth)],
    );
    return result.rows.map(r => isoHeader(r));
  }

  async get(id: string, auth: AuthContext): Promise<StockTransfer | null> {
    const header = await selectHeader(this.pool, id, auth.branchId, false, await allowedLocationIds(this.pool, auth));
    return header ? detail(this.pool, header) : null;
  }
}
