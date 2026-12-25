import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { StockTransferRepository } from '../application/stock-transfer-repository.js';
import {
  STOCK_TRANSFER_STATUSES,
  type NegativeStockLine, type NegativeStockWarningLine, type StockTransfer, type StockTransferInput, type StockTransferLine,
  type StockTransferLineView, type StockTransferListQuery, type StockTransferReceiveInput, type StockTransferStatus,
  type StockTransferFilters, type StockTransferStatusCounts, type StockTransferSummary, type StockTransferView,
} from '../domain/stock-transfer.js';
import type { TransferItemRow, TransferPairRow } from '../domain/issuance.js';
import type { TransferLiveRow } from '../domain/live-rows.js';
import { likePattern, toPage, withoutCursorText, type Page } from '../domain/paging.js';
import type { StockMovement } from '../domain/stock.js';
import { appendStockMovementAudit } from './stock-audit.js';
import { appendStockTransferAudit, type NegativeStockConfirmation } from './stock-transfer-audit.js';
import { withTransaction } from './transaction.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { appendRequisitionAudit, loadRequisition, refreshRequisitionStatus } from './requisition-store.js';
import { markPairToCheck, markRecordLocked } from '../../platform/outbox/record-locks.js';
import { withLiveVersion, writeLiveChanges } from './live-changes.js';
import { lockStockPair } from './pair-lock.js';
import {
  emitArrivalResolved, emitExcessReceived, emitRequisitionEvents, emitTransferArrived, emitWentNegative,
} from './outbox-events.js';

type Queryable = Pool | PoolClient;
type HeaderRow = Omit<StockTransfer, 'created_at' | 'updated_at' | 'lines'> & { created_at: Date; updated_at: Date };
type SummaryRow = Omit<StockTransferSummary, 'created_at' | 'updated_at' | 'settled_at'> & { created_at: Date; updated_at: Date; settled_at: Date | null };
type MovementRow = Omit<StockMovement, 'created_at'> & { created_at: Date };

const HEADER_COLUMNS = `st.id, st.transfer_number, sl.branch_id, st.from_location_id, st.to_location_id,
  st.status, st.status_reason, st.stock_requisition_id, rq.requisition_number, st.created_at, st.updated_at,
  st.live_version::text AS live_version`;

const statusConflict = (header: HeaderRow, action: string) => new AppError(409, 'TRANSFER_STATUS_CONFLICT',
  `Transfer ${header.transfer_number} is ${header.status} and cannot be ${action}`);

function isoHeader<T extends { created_at: Date; updated_at: Date }>(row: T) {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

const advisoryLock = lockStockPair;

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
 * Items of `itemIds` that an open stock count (COUNTING / SUBMITTED) at
 * `locationId` covers. Blind count (OQ-6, QA S3 note): while such a count is
 * open, a caller without `stock.view` must not learn the book quantity by
 * trying sends of different sizes and watching for the minus warning.
 */
async function itemsUnderOpenCount(client: PoolClient, locationId: string, itemIds: string[]): Promise<Set<string>> {
  const result = await client.query<{ item_id: string }>(
    `SELECT DISTINCT l.item_id::text AS item_id
     FROM stock_count c JOIN stock_count_line l ON l.stock_count_id = c.id
     WHERE c.location_id = $1 AND c.status IN ('COUNTING', 'SUBMITTED') AND l.item_id = ANY($2::uuid[])`,
    [locationId, itemIds],
  );
  return new Set(result.rows.map(r => r.item_id));
}

/**
 * ADR-0018 D-02: without confirmNegative, a line that would leave a balance
 * below zero stops the request with 409 STOCK_WILL_GO_NEGATIVE (nothing is
 * written: the caller's transaction rolls back). With it, returns what the
 * audit row records (always with the balances); null when no line goes below zero.
 * Blind count (ADR-0018 update): for a caller without `stock.view`, a line
 * whose item an open count covers at the source gets the same warning
 * (without numbers) for any quantity, so the warning reveals nothing;
 * confirming works as for any warning.
 */
async function confirmNegative(
  client: PoolClient, checks: BalanceCheck[], confirmed: boolean | undefined, auth: AuthContext,
): Promise<NegativeStockConfirmation | null> {
  const negative = checks.filter(c => c.negative).map(warningLine);
  if (confirmed !== true) {
    let warned = negative;
    if (!hasPermission(auth, 'stock.view') && checks.length > 0) {
      const blind = await itemsUnderOpenCount(client, checks[0]!.location_id, checks.map(c => c.item_id));
      if (blind.size > 0) warned = checks.filter(c => c.negative || blind.has(c.item_id)).map(warningLine);
    }
    if (warned.length === 0) return null;
    const places = [...new Set(warned.map(l => l.location_name))].join(', ');
    throw new AppError(409, 'STOCK_WILL_GO_NEGATIVE',
      `Stock at ${places} will go below zero; send again with confirmNegative: true to save anyway`,
      { lines: warned.map(line => warningFor(line, auth)) });
  }
  if (negative.length === 0) return null;
  return { confirmed_by: auth.userId, confirmed_role: auth.role, lines: negative };
}

/**
 * Which end of a transfer must be in a Kitchen user's kitchen set (ADR-0019
 * D-02, design 1.3): to list and open, the source **or** the destination; to
 * receive or cancel, the destination.
 */
type ScopeEnd = 'EITHER' | 'DESTINATION';

/**
 * Branch-scoped header (branch inherited from the source location); optionally
 * row-locked. `scope` (Kitchen users, ADR-0019 D-02): only a transfer with the
 * `end` in the kitchen set is found; null = no limit.
 */
async function selectHeader(
  client: Queryable, id: string, branchId: string, lock: boolean, scope: string[] | null = null, end: ScopeEnd = 'DESTINATION',
): Promise<HeaderRow | null> {
  const scoped = end === 'EITHER'
    ? '(st.to_location_id = ANY($3::uuid[]) OR st.from_location_id = ANY($3::uuid[]))'
    : 'st.to_location_id = ANY($3::uuid[])';
  const result = await client.query<HeaderRow>(
    `SELECT ${HEADER_COLUMNS} FROM stock_transfer st JOIN stock_location sl ON sl.id = st.from_location_id
     LEFT JOIN stock_requisition rq ON rq.id = st.stock_requisition_id
     WHERE st.id = $1 AND sl.branch_id = $2 AND ($3::uuid[] IS NULL OR ${scoped})${lock ? ' FOR UPDATE OF st' : ''}`,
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
            s.excess_quantity, s.excess_movement_id, l.stock_requisition_line_id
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

/** What a send from a kitchen demand adds to the ADR-0011 / ADR-0018 send path (ADR-0019 D-03). */
export interface DemandSend {
  requisitionId: string;
  /** item id -> demand line id, for every line sent. */
  lineIdByItem: Map<string, string>;
  /** Runs under the location and item locks, before the stock checks; throws the demand errors. */
  validate: () => Promise<void>;
}

/**
 * ADR-0019 D-01: items that need approval may not go into a kitchen on a
 * direct transfer (the database trigger refuses it as well).
 */
async function refuseApprovalItemsIntoKitchen(client: PoolClient, input: StockTransferInput): Promise<void> {
  const blocked = await client.query<{ line_no: number; item_id: string; item_code: string; item_name: string }>(
    `SELECT t.n::int AS line_no, im.id::text AS item_id, im.item_code, im.item_name
     FROM unnest($1::uuid[]) WITH ORDINALITY AS t(item_id, n)
     JOIN item_master im ON im.id = t.item_id
     WHERE im.needs_kitchen_approval AND inventory_is_into_kitchen($2::uuid, $3::uuid)
     ORDER BY t.n`,
    [input.lines.map(l => l.item_id), input.from_location_id, input.to_location_id],
  );
  if (blocked.rows.length === 0) return;
  const names = blocked.rows.map(r => r.item_name).join(', ');
  throw new AppError(409, 'APPROVAL_REQUIRED',
    `${names} ${blocked.rows.length === 1 ? 'needs' : 'need'} approval before it can be sent to a kitchen. Send it from an approved demand.`,
    { lines: blocked.rows });
}

/**
 * The ADR-0011 / ADR-0018 send path inside the caller's transaction: a direct
 * transfer (`demand` null) or a send from a kitchen demand, whose row lock the
 * caller already holds (lock order 1.6: demand, locations, items, pairs).
 * Returns null when a location or item is missing or outside the caller's
 * branch / kitchen set (404, nothing leaked).
 */
export async function sendTransfer(
  client: PoolClient, input: StockTransferInput, auth: AuthContext, demand: DemandSend | null,
): Promise<StockTransfer | null> {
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

  // 2b. ADR-0019 D-01, under the item locks (a concurrent change of the
  // setting has committed or waits): a demand send checks its lines against
  // what may still be sent; a direct transfer of an item that needs
  // approval into a kitchen is refused, for every role (409 APPROVAL_REQUIRED),
  // before any minus-stock question is asked.
  if (demand) await demand.validate();
  else await refuseApprovalItemsIntoKitchen(client, input);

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
  const confirmation = await confirmNegative(client, checks, input.confirmNegative, auth);

  // 4. Header, then per line: TRANSFER_OUT movement (audited) + line.
  const inserted = await client.query<{ id: string }>(
    'INSERT INTO stock_transfer (id, from_location_id, to_location_id, stock_requisition_id) VALUES ($1, $2, $3, $4) RETURNING id',
    [randomUUID(), input.from_location_id, input.to_location_id, demand?.requisitionId ?? null],
  );
  const transferId = inserted.rows[0]!.id;
  // Live data (L1): a new row is invisible to others until commit, as good as its lock.
  markRecordLocked(client, 'TRANSFER', transferId);
  const movementIds: string[] = [];
  for (const [i, line] of input.lines.entries()) {
    const movement = await insertMovement(client, auth, line.item_id, input.from_location_id, 'TRANSFER_OUT', `-${line.quantity}`);
    movementIds.push(movement.id);
    await client.query(
      `INSERT INTO stock_transfer_line (id, stock_transfer_id, line_no, item_id, sent_quantity, out_movement_id, stock_requisition_line_id)
       VALUES ($1, $2, $3, $4, $5::numeric, $6, $7)`,
      [randomUUID(), transferId, i + 1, line.item_id, line.quantity, movement.id, demand?.lineIdByItem.get(line.item_id) ?? null],
    );
  }
  const header = await selectHeader(client, transferId, auth.branchId, false);
  const transfer = await detail(client, header!);
  await appendStockTransferAudit(client, auth, 'CREATE', null, transfer, confirmation);
  // P1 notifications 6.2: the new transfer is invisible to others until commit (as good as its lock).
  await emitTransferArrived(client, auth, transfer, transfer.lines.length);
  await emitWentNegative(client, auth, checks.map((c, i) => ({ ...c, movementId: movementIds[i]! })), transfer.transfer_number);
  return transfer;
}

/**
 * ADR-0021 (A6): location and line item names for API answers (send from a
 * demand included). Audit snapshots and outbox events keep the plain transfer.
 */
export async function withTransferLabels(client: Queryable, transfer: StockTransfer): Promise<StockTransferView> {
  const names = await client.query<{ id: string; name: string }>('SELECT id, name FROM stock_location WHERE id = ANY($1::uuid[])',
    [[transfer.from_location_id, transfer.to_location_id]]);
  const nameOf = new Map(names.rows.map(row => [row.id, row.name]));
  const items = await client.query<{ id: string; item_code: string; item_name: string; base_uom: string }>(
    `SELECT im.id, im.item_code, im.item_name, um.name AS base_uom
     FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id WHERE im.id = ANY($1::uuid[])`,
    [[...new Set(transfer.lines.map(line => line.item_id))]],
  );
  const itemOf = new Map(items.rows.map(({ id, ...item }) => [id, item]));
  return {
    ...transfer,
    from_location_name: nameOf.get(transfer.from_location_id) ?? '',
    to_location_name: nameOf.get(transfer.to_location_id) ?? '',
    lines: transfer.lines.map((line): StockTransferLineView => {
      const item = itemOf.get(line.item_id);
      if (!item) throw new Error('Transfer line references a missing item');
      return { ...line, ...item };
    }),
  };
}

/**
 * The transfer list row (ADR-0021 A6), one definition for the list API and
 * for live data events (design 4.2: an event row and a list row never differ).
 */
/**
 * Mahir 4.5 (contract 4.1a): the newest settlement of a transfer (receive or cancel); null while SENT. The sender is the
 * actor of the transfer's CREATE audit row (column grant: stock_transfer_id, action, actor_id only), by name.
 */
const SETTLED_AT_SQL = `(SELECT max(s.created_at) FROM stock_transfer_line sl2
  JOIN stock_transfer_settlement s ON s.stock_transfer_line_id = sl2.id WHERE sl2.stock_transfer_id = st.id)`;
const TRANSFER_ROW_COLUMNS = `st.id, st.transfer_number, st.from_location_id, sl.name AS from_location_name,
  st.to_location_id, tl.name AS to_location_name, st.status, rq.requisition_number,
  (SELECT count(*) FROM stock_transfer_line l WHERE l.stock_transfer_id = st.id)::int AS line_count,
  (SELECT u.display_name FROM stock_transfer_audit a JOIN app_user u ON u.id::text = a.actor_id
   WHERE a.stock_transfer_id = st.id AND a.action = 'CREATE' LIMIT 1) AS created_by_name, st.status_reason, ${SETTLED_AT_SQL} AS settled_at,
  st.created_at, st.updated_at, st.live_version::text AS live_version`;
const TRANSFER_ROW_FROM = `FROM stock_transfer st
  JOIN stock_location sl ON sl.id = st.from_location_id
  JOIN stock_location tl ON tl.id = st.to_location_id
  LEFT JOIN stock_requisition rq ON rq.id = st.stock_requisition_id`;

/** A list row as the API answers it (times as ISO text). */
const summaryOf = (row: SummaryRow): StockTransferSummary => ({ ...isoHeader(row), settled_at: row.settled_at ? row.settled_at.toISOString() : null });

/** Live rows of the given transfers (live data events): the list row without the 4.5 columns (TransferLiveRow). */
export async function transferRowsByIds(db: Queryable, ids: string[]): Promise<TransferLiveRow[]> {
  const result = await db.query<SummaryRow>(`SELECT ${TRANSFER_ROW_COLUMNS} ${TRANSFER_ROW_FROM} WHERE st.id = ANY($1::uuid[]) ORDER BY st.id`, [ids]);
  return result.rows.map(row => {
    const { created_by_name: _by, status_reason: _reason, settled_at: _settled, ...live } = summaryOf(row);
    void _by; void _reason; void _settled;
    return live;
  });
}

/**
 * The WHERE of the transfer list and its 4.5 views (contract 4.1), over `st` / `sl` / `tl` / `rq` of TRANSFER_ROW_FROM: the
 * caller's branch, the Kitchen set (from or to in it), and the filters; each value is appended to `params`. `itemSearch`:
 * `search` matches a line's item code / name (4.1b) instead of the list's numbers and names.
 */
function transferWhere(query: StockTransferFilters, branchId: string, scope: string[] | null, params: unknown[], itemSearch = false): string {
  const p = (value: unknown) => { params.push(value); return `$${params.length}`; };
  const parts = [`sl.branch_id = ${p(branchId)}`, 'tl.branch_id = sl.branch_id'];
  if (scope !== null) {
    const set = p(scope);
    parts.push(`(st.to_location_id = ANY(${set}::uuid[]) OR st.from_location_id = ANY(${set}::uuid[]))`);
  }
  if (query.status) parts.push(`st.status = ${p(query.status)}`);
  if (query.requisition_id) parts.push(`st.stock_requisition_id = ${p(query.requisition_id)}`);
  if (query.origin) parts.push(`st.stock_requisition_id IS ${query.origin === 'demand' ? 'NOT ' : ''}NULL`);
  if (query.from_location_id) parts.push(`st.from_location_id = ${p(query.from_location_id)}`);
  if (query.to_location_id) parts.push(`st.to_location_id = ${p(query.to_location_id)}`);
  if (query.date_from) parts.push(`st.created_at >= (${p(query.date_from)}::date::timestamp AT TIME ZONE 'Asia/Karachi')`);
  if (query.date_to) parts.push(`st.created_at < ((${p(query.date_to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`);
  if (query.search && !itemSearch) {
    const like = p(likePattern(query.search));
    parts.push(`(st.transfer_number ILIKE ${like} OR rq.requisition_number ILIKE ${like} OR sl.name ILIKE ${like} OR tl.name ILIKE ${like})`);
  }
  return parts.join(' AND ');
}

/** Locks the demand row (first in the lock order) and returns its snapshot for the audit. */
async function lockAndLoadRequisition(client: PoolClient, requisitionId: string, branchId: string) {
  await client.query('SELECT 1 FROM stock_requisition WHERE id = $1 FOR UPDATE', [requisitionId]);
  markRecordLocked(client, 'REQUISITION', requisitionId);
  const demand = await loadRequisition(client, requisitionId, branchId, null);
  if (!demand) throw new Error('A demand transfer has no demand in its branch');
  return demand;
}

export class PgStockTransferRepository implements StockTransferRepository {
  constructor(private readonly pool: Pool) {}

  async send(input: StockTransferInput, auth: AuthContext): Promise<StockTransferView | null> {
    return withTransaction(this.pool, async client => {
      const transfer = await sendTransfer(client, input, auth, null);
      if (!transfer) return null;
      const labelled = await withTransferLabels(client, transfer);
      return withLiveVersion(labelled, await writeLiveChanges(client, auth, { transfers: [labelled] }));
    });
  }

  async receive(id: string, input: StockTransferReceiveInput, auth: AuthContext): Promise<StockTransferView | null> {
    return withTransaction(this.pool, async (client) => {
      // Row lock first: a concurrent receive/cancel of this transfer waits here.
      const scope = await allowedLocationIds(client, auth);
      const header = await selectHeader(client, id, auth.branchId, true, scope);
      if (!header) return null;
      markRecordLocked(client, 'TRANSFER', header.id);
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
      // Locations FOR SHARE, then the items FOR SHARE in id order (the send's
      // order): the approval setting read below cannot change before commit.
      await client.query('SELECT 1 FROM stock_location WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
        [[header.from_location_id, header.to_location_id]]);
      await client.query('SELECT 1 FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
        [[...new Set(ordered.map(o => o.line.item_id))].sort()]);
      // ADR-0019 1.4a / Q-038: for an item that needs approval going into a
      // kitchen, nothing beyond what was sent (and so approved) is received,
      // whoever receives (database trigger as backstop). Current setting applies.
      const excessLineIds = ordered.filter((_, i) => quantities.rows[i]!.has_excess).map(o => o.line.id);
      if (excessLineIds.length > 0) {
        const approvalExcess = await client.query<{ line_id: string; item_code: string; item_name: string; sent_quantity: string }>(
          `SELECT l.id::text AS line_id, im.item_code, im.item_name, l.sent_quantity::text AS sent_quantity
           FROM stock_transfer_line l JOIN item_master im ON im.id = l.item_id
           WHERE l.id = ANY($1::uuid[]) AND im.needs_kitchen_approval AND inventory_is_into_kitchen($2::uuid, $3::uuid)
           ORDER BY l.line_no`,
          [excessLineIds, header.from_location_id, header.to_location_id],
        );
        if (approvalExcess.rows.length > 0) {
          throw new AppError(409, 'EXCESS_NOT_ALLOWED_APPROVAL_ITEM',
            `${approvalExcess.rows.map(r => r.item_name).join(', ')} needs approval for a kitchen: no more than was sent can be received. Enter the quantity sent and report the difference`,
            { lines: approvalExcess.rows });
        }
      }
      const excessLines = ordered.flatMap(({ line }, i) => (quantities.rows[i]!.has_excess
        ? [{ lineNo: line.line_no, itemId: line.item_id, quantity: quantities.rows[i]!.excess }] : []));

      await lockPairs(client, [
        ...ordered.map(({ line }) => ({ itemId: line.item_id, locationId: header.to_location_id })),
        ...excessLines.map(l => ({ itemId: l.itemId, locationId: header.from_location_id })),
      ]);
      const excessChecks = excessLines.length > 0 ? await outgoingBalances(client, header.from_location_id, excessLines) : [];
      const confirmation = excessLines.length > 0
        ? await confirmNegative(client, excessChecks, input.confirmNegative, auth)
        : null;
      const excessMovementIds = new Map<number, string>();
      for (const [i, { line, entry }] of ordered.entries()) {
        const q = quantities.rows[i]!;
        markPairToCheck(client, auth.branchId, line.item_id, header.to_location_id); // Mahir 6.9: also when 0 is received
        const movement = q.positive
          ? await insertMovement(client, auth, line.item_id, header.to_location_id, 'TRANSFER_IN', entry.received_quantity)
          : null;
        const excessMovement = q.has_excess
          ? await insertMovement(client, auth, line.item_id, header.from_location_id, 'TRANSFER_EXCESS_OUT', `-${q.excess}`)
          : null;
        if (excessMovement) excessMovementIds.set(line.line_no, excessMovement.id);
        await insertSettlement(client, line.id, 'RECEIVE', {
          received: entry.received_quantity, variance: q.variance, reason: q.differs ? entry.variance_reason! : null,
          movementId: movement?.id ?? null, excess: excessMovement ? q.excess : null, excessMovementId: excessMovement?.id ?? null,
        });
      }
      await finish(client, id, 'RECEIVED', null);
      const after = await detail(client, (await selectHeader(client, id, auth.branchId, false))!);
      await appendStockTransferAudit(client, auth, 'RECEIVE', before, after, confirmation);
      // P1 notifications 6.2, under the transfer lock: arrival resolved, excess, crossing below zero at the source.
      await emitArrivalResolved(client, auth, after, 'RECEIVED');
      const excessByLine = new Map(excessChecks.map(c => [c.line_no, c]));
      await emitExcessReceived(client, auth, after, ordered.flatMap(({ line, entry }) => {
        const check = excessByLine.get(line.line_no);
        return check ? [{ item_name: check.item_name, sent_quantity: line.sent_quantity, received_quantity: entry.received_quantity, unit: check.base_uom }] : [];
      }));
      await emitWentNegative(client, auth, excessChecks.map(c => ({ ...c, movementId: excessMovementIds.get(c.line_no)! })), after.transfer_number);
      const labelled = await withTransferLabels(client, after);
      return withLiveVersion(labelled, await writeLiveChanges(client, auth, { transfers: [labelled] }));
    });
  }

  async cancel(id: string, reason: string, auth: AuthContext): Promise<StockTransferView | null> {
    return withTransaction(this.pool, async (client) => {
      const scope = await allowedLocationIds(client, auth);
      // ADR-0019 lock order (design 1.6): a transfer sent from a demand locks
      // the demand first, then the transfer. The link never changes, so it is
      // read without a lock.
      const link = await selectHeader(client, id, auth.branchId, false, scope);
      if (!link) return null;
      const demandBefore = link.stock_requisition_id
        ? await lockAndLoadRequisition(client, link.stock_requisition_id, auth.branchId)
        : null;
      const header = await selectHeader(client, id, auth.branchId, true, scope);
      if (!header) return null;
      markRecordLocked(client, 'TRANSFER', header.id);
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
      await emitArrivalResolved(client, auth, after, 'CANCELLED');
      if (demandBefore) {
        // OQ-3: the cancelled quantity is open again on the demand.
        await refreshRequisitionStatus(client, demandBefore.id);
        const demandAfter = (await loadRequisition(client, demandBefore.id, auth.branchId, null))!;
        await appendRequisitionAudit(client, auth, 'TRANSFER_CANCELLED', demandBefore, demandAfter,
          { cancelled_transfer: { id: after.id, transfer_number: after.transfer_number, reason } });
        // P1 notifications 6.2 / Q-047: something to send again, or a closed waiting line
        // open (and waiting) again. The demand lock is held (taken first).
        await emitRequisitionEvents(client, auth, demandBefore, demandAfter,
          { key: `transfer_cancel:${after.id}`, approvalOutcome: 'CLOSED', readyOutcome: 'CLOSED' });
      }
      const labelled = await withTransferLabels(client, after);
      const versions = await writeLiveChanges(client, auth, { transfers: [labelled], requisitions: demandBefore ? [demandBefore.id] : [] });
      return withLiveVersion(labelled, versions);
    });
  }

  async list(query: Omit<StockTransferListQuery, 'summary'>, auth: AuthContext): Promise<Page<StockTransferSummary>> {
    const limit = query.limit;
    const cursor = query.cursor ?? null;
    const params: unknown[] = [];
    const where = transferWhere(query, auth.branchId, await allowedLocationIds(this.pool, auth), params);
    const after = cursor ? ` AND (st.created_at, st.id) < ($${params.push(cursor[0])}::timestamptz, $${params.push(cursor[1])}::uuid)` : '';
    const cap = limit === undefined ? '' : ` LIMIT $${params.push(limit + 1)}`;
    const result = await this.pool.query<SummaryRow & { created_at_text: string }>(
      `SELECT ${TRANSFER_ROW_COLUMNS}, st.created_at::text AS created_at_text
       ${TRANSFER_ROW_FROM}
       WHERE ${where}${after}
       ORDER BY st.created_at DESC, st.id DESC${cap}`,
      params,
    );
    const map = (row: (typeof result.rows)[number]): StockTransferSummary => summaryOf(withoutCursorText(row));
    if (limit === undefined) return { rows: result.rows.map(map), next_cursor: null };
    return toPage(result.rows, limit, row => [row.created_at_text, row.id], map);
  }

  async statusCounts(auth: AuthContext): Promise<StockTransferStatusCounts> {
    const result = await this.pool.query<{ status: StockTransferStatus; n: number; received_today: number }>(
      `SELECT st.status, count(*)::int AS n,
              count(*) FILTER (WHERE st.status = 'RECEIVED'
                AND (${SETTLED_AT_SQL} AT TIME ZONE 'Asia/Karachi')::date = (now() AT TIME ZONE 'Asia/Karachi')::date)::int AS received_today
       FROM stock_transfer st
       JOIN stock_location sl ON sl.id = st.from_location_id
       JOIN stock_location tl ON tl.id = st.to_location_id
       WHERE sl.branch_id = $1 AND tl.branch_id = $1
         AND ($2::uuid[] IS NULL OR st.to_location_id = ANY($2::uuid[]) OR st.from_location_id = ANY($2::uuid[]))
       GROUP BY st.status`,
      [auth.branchId, await allowedLocationIds(this.pool, auth)],
    );
    const counts = { ...Object.fromEntries(STOCK_TRANSFER_STATUSES.map(status => [status, 0])), received_today: 0 } as StockTransferStatusCounts;
    for (const row of result.rows) {
      counts[row.status] = row.n;
      if (row.status === 'RECEIVED') counts.received_today = row.received_today;
    }
    return counts;
  }

  /** Mahir 4.5 (4.1b): per item and route; quantities summed in SQL. At most `max` + 1 rows (null = every row). */
  async byItem(query: StockTransferFilters, max: number | null, auth: AuthContext): Promise<TransferItemRow[]> {
    const params: unknown[] = [];
    const where = transferWhere(query, auth.branchId, await allowedLocationIds(this.pool, auth), params, true);
    const search = query.search ? ` AND (im.item_code ILIKE $${params.push(likePattern(query.search))} OR im.item_name ILIKE $${params.length})` : '';
    const result = await this.pool.query<TransferItemRow>(
      `SELECT im.id::text AS item_id, im.item_code, im.item_name, um.name AS base_uom,
              st.from_location_id::text AS from_location_id, sl.name AS from_location_name,
              st.to_location_id::text AS to_location_id, tl.name AS to_location_name,
              COALESCE(sum(l.sent_quantity) FILTER (WHERE st.status <> 'CANCELLED'), 0)::numeric(18,6)::text AS sent_quantity,
              COALESCE(sum(s.received_quantity) FILTER (WHERE s.kind = 'RECEIVE'), 0)::numeric(18,6)::text AS received_quantity,
              COALESCE(sum(l.sent_quantity) FILTER (WHERE st.status = 'SENT'), 0)::numeric(18,6)::text AS in_transit_quantity,
              COALESCE(sum(l.sent_quantity) FILTER (WHERE st.status = 'CANCELLED'), 0)::numeric(18,6)::text AS cancelled_quantity
       ${TRANSFER_ROW_FROM}
       JOIN stock_transfer_line l ON l.stock_transfer_id = st.id
       LEFT JOIN stock_transfer_settlement s ON s.stock_transfer_line_id = l.id
       JOIN item_master im ON im.id = l.item_id
       JOIN uom_master um ON um.id = im.base_uom_id
       WHERE ${where}${search}
       GROUP BY im.id, um.name, st.from_location_id, sl.name, st.to_location_id, tl.name
       ORDER BY lower(im.item_name), im.item_code, lower(sl.name), st.from_location_id, lower(tl.name), st.to_location_id
       LIMIT $${params.push(max === null ? null : max + 1)}`,
      params,
    );
    return result.rows;
  }

  /** Mahir 4.5 (4.1c): per route (from, to); counts in SQL. At most `max` + 1 rows (null = every row). */
  async byPair(query: StockTransferFilters, max: number | null, auth: AuthContext): Promise<TransferPairRow[]> {
    const params: unknown[] = [];
    const where = transferWhere(query, auth.branchId, await allowedLocationIds(this.pool, auth), params);
    const result = await this.pool.query<TransferPairRow>(
      `SELECT st.from_location_id::text AS from_location_id, sl.name AS from_location_name,
              st.to_location_id::text AS to_location_id, tl.name AS to_location_name,
              count(*) FILTER (WHERE st.status <> 'CANCELLED')::int AS transfer_count,
              count(*) FILTER (WHERE st.status = 'SENT')::int AS in_transit_count,
              count(*) FILTER (WHERE st.status = 'RECEIVED')::int AS received_count,
              count(*) FILTER (WHERE st.status = 'CANCELLED')::int AS cancelled_count,
              COALESCE(sum((SELECT count(*) FROM stock_transfer_line l WHERE l.stock_transfer_id = st.id)) FILTER (WHERE st.status = 'SENT'), 0)::int
                AS in_transit_line_count
       ${TRANSFER_ROW_FROM}
       WHERE ${where}
       GROUP BY st.from_location_id, sl.name, st.to_location_id, tl.name
       ORDER BY lower(sl.name), st.from_location_id, lower(tl.name), st.to_location_id
       LIMIT $${params.push(max === null ? null : max + 1)}`,
      params,
    );
    return result.rows;
  }

  async get(id: string, auth: AuthContext): Promise<StockTransferView | null> {
    // Kitchen users open transfers into or out of their kitchen set (design 1.3).
    const header = await selectHeader(this.pool, id, auth.branchId, false, await allowedLocationIds(this.pool, auth), 'EITHER');
    return header ? withTransferLabels(this.pool, await detail(this.pool, header)) : null;
  }
}
