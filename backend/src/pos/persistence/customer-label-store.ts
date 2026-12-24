import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import {
  LEVEL_NEEDS_CONDITION, MAX_ACTIVE_LEVELS, type CustomerGroupInput, type LevelCreateInput, type LevelPatchInput, type LevelsQuery,
} from '../domain/customer-label-schemas.js';
import type { CustomerLabels, CustomerLevelRow } from '../domain/pay-types.js';
import { readActiveLevels, readFigures, readHeldLevels } from './customer-figures-sql.js';
import { activeGroup, customerNotFound } from './customer-store.js';
import { appendMenuAudit } from './menu-audit.js';
import { setupWrite, Unchanged } from './menu-write.js';
import { appendMoneyAudit } from './money-audit.js';
import { validationError } from './pos-errors.js';
import { sameName } from './setup-store.js';
import { ts } from './sql-time.js';

/**
 * Customer levels and the group of a customer (Mahir parity 9.4, docs/engineering/mahir-9.4-groups-levels-contract.md 2 – 4,
 * 6). The groups themselves are a setup list (setup-store.ts). Another branch's id answers 404. Labels only: nothing here
 * reads or writes a price, a bill or a credit field.
 */
type Db = Pick<PoolClient, 'query'>;
/** A level without its count of customers: what is stored, and what the audit keeps. */
type StoredLevel = Omit<CustomerLevelRow, 'customer_count'>;

const LEVEL_SELECT = `SELECT l.id, l.name, l.colour, l.rank, l.min_spend::text AS min_spend, l.min_orders, l.window_days, l.hold_days, l.active,
  ${ts('l.created_at')} AS created_at, ${ts('l.updated_at')} AS updated_at FROM pos_customer_level l`;
const FIELDS = ['name', 'colour', 'rank', 'min_spend', 'min_orders', 'window_days', 'hold_days', 'active'] as const;

/** How many customers have each level as theirs now, by level id. */
async function countHolders(db: Db, branchId: string): Promise<(levelId: string) => number> {
  const counts = new Map<string, number>();
  for (const { id } of (await readHeldLevels(db, branchId, await readActiveLevels(db, branchId), null)).values()) counts.set(id, (counts.get(id) ?? 0) + 1);
  return id => counts.get(id) ?? 0;
}

export async function listLevels(pool: Pool, branchId: string, query: LevelsQuery): Promise<Page<CustomerLevelRow>> {
  const cursor = query.cursor ?? null;
  return readFigures(pool, async db => {
    const rows = (await db.query<StoredLevel & { sort_name: string }>(
      `${LEVEL_SELECT.replace('SELECT l.id,', 'SELECT lower(l.name) AS sort_name, l.id,')}
       WHERE l.branch_id = $1 AND ($2::boolean IS NULL OR l.active = $2)
         AND ($3::int IS NULL OR l.rank < $3 OR (l.rank = $3 AND (lower(l.name), l.id) > ($4::text, $5::uuid)))
       ORDER BY l.rank DESC, lower(l.name), l.id LIMIT $6`,
      [branchId, query.active ?? null, cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, query.limit + 1])).rows;
    const holders = await countHolders(db, branchId);
    return toPage(rows, query.limit, row => [row.rank, row.sort_name, row.id],
      ({ sort_name: _s, ...row }) => { void _s; return { ...row, customer_count: holders(row.id) }; });
  });
}

/** One level write at a time per branch: the limit of active levels and the rank are checked, then written. */
const lockLevels = (client: Db, branchId: string) =>
  client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [JSON.stringify(['customer-level', branchId])]);

/** 409 for the name of another level, the rank of another active level, and one active level too many. */
async function checkLevel(client: Db, branchId: string, id: string | null, level: { name: string; rank: number; active: boolean }): Promise<void> {
  const named = await sameName(client, 'pos_customer_level', branchId, level.name, id);
  if (named) throw new AppError(409, 'DUPLICATE_CUSTOMER_LEVEL_NAME', 'A customer level with this name already exists', { existing_id: named });
  if (!level.active) return;
  const others = (await client.query<{ id: string; rank: number }>(
    'SELECT id, rank FROM pos_customer_level WHERE branch_id = $1 AND active AND ($2::uuid IS NULL OR id <> $2)', [branchId, id])).rows;
  const ranked = others.find(other => other.rank === level.rank);
  if (ranked) throw new AppError(409, 'DUPLICATE_CUSTOMER_LEVEL_RANK', 'Another active level already has this rank', { existing_id: ranked.id });
  if (others.length >= MAX_ACTIVE_LEVELS) {
    throw new AppError(409, 'CUSTOMER_LEVEL_LIMIT', `At most ${MAX_ACTIVE_LEVELS} levels can be active`, { max: MAX_ACTIVE_LEVELS });
  }
}

const storedLevel = async (db: Db, branchId: string, id: string): Promise<StoredLevel | undefined> =>
  (await db.query<StoredLevel>(`${LEVEL_SELECT} WHERE l.id = $1 AND l.branch_id = $2`, [id, branchId])).rows[0];

/** The answer of a write, read after its COMMIT: who holds the level now, with the new limits (L-6). */
const withCount = async (pool: Pool, branchId: string, row: StoredLevel): Promise<CustomerLevelRow> =>
  ({ ...row, customer_count: (await readFigures(pool, db => countHolders(db, branchId)))(row.id) });

export async function createLevel(pool: Pool, auth: AuthContext, input: LevelCreateInput): Promise<CustomerLevelRow> {
  return withCount(pool, auth.branchId, await setupWrite(pool, async client => {
    await lockLevels(client, auth.branchId);
    await checkLevel(client, auth.branchId, null, { ...input, active: true });
    const id = randomUUID();
    await client.query(
      `INSERT INTO pos_customer_level (id, branch_id, name, colour, rank, min_spend, min_orders, window_days, hold_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, auth.branchId, input.name, input.colour, input.rank, input.min_spend, input.min_orders, input.window_days, input.hold_days]);
    const after = (await storedLevel(client, auth.branchId, id))!;
    await appendMenuAudit(client, auth, { entityType: 'CUSTOMER_LEVEL', entityId: id, action: 'CREATE', menuVersion: null, before: null, after });
    return after;
  }));
}

/** L-6: new limits hold at once, also over past bills. Same values: nothing written. */
export async function updateLevel(pool: Pool, auth: AuthContext, id: string, patch: LevelPatchInput): Promise<CustomerLevelRow> {
  return withCount(pool, auth.branchId, await setupWrite(pool, async client => {
    await lockLevels(client, auth.branchId);
    const before = await storedLevel(client, auth.branchId, id);
    if (!before) throw new AppError(404, 'CUSTOMER_LEVEL_NOT_FOUND', 'Customer level not found');
    const given = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<StoredLevel>;
    const next: StoredLevel = { ...before, ...given };
    if (FIELDS.every(field => next[field] === before[field])) return new Unchanged(before);
    if (next.min_spend === '0.00' && next.min_orders === 0) throw validationError(['min_spend'], LEVEL_NEEDS_CONDITION);
    await checkLevel(client, auth.branchId, id, next);
    await client.query(
      `UPDATE pos_customer_level SET name = $2, colour = $3, rank = $4, min_spend = $5, min_orders = $6, window_days = $7, hold_days = $8, active = $9
       WHERE id = $1`, [id, ...FIELDS.map(field => next[field])]);
    const after = (await storedLevel(client, auth.branchId, id))!;
    await appendMenuAudit(client, auth, { entityType: 'CUSTOMER_LEVEL', entityId: id, action: 'UPDATE', menuVersion: null, before, after });
    return after;
  }));
}

/** The active groups and levels, for the filters and the customer form (names only, no limits). */
export async function customerLabels(pool: Pool, branchId: string): Promise<CustomerLabels> {
  const db = readerFor(pool);
  const groups = (await db.query<{ id: string; name: string }>({
    name: 'mahir94-label-groups',
    text: 'SELECT id, name FROM pos_customer_group WHERE branch_id = $1 AND active ORDER BY sort_order, lower(name), id', values: [branchId],
  })).rows;
  return { groups, levels: (await readActiveLevels(db, branchId)).map(({ id, name, colour }) => ({ id, name, colour })) };
}

/**
 * G-3: one active group, or none, for up to 200 customers, all or nothing. The group is held FOR SHARE (a switch-off
 * waits), then the customers are locked in id order with the lock of lockCustomer (bill-write.ts). One audit row per
 * customer whose group changes; the others are not written.
 */
export async function setCustomerGroup(pool: Pool, auth: AuthContext, input: CustomerGroupInput): Promise<{ changed: number }> {
  return withRetriedTransaction(pool, async client => {
    const group = input.group_id === null ? null : await activeGroup(client, auth.branchId, input.group_id, true);
    const rows = (await client.query<{ id: string; group_id: string | null }>(
      'SELECT id, group_id FROM pos_customer WHERE branch_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE', [auth.branchId, input.customer_ids])).rows;
    if (rows.length !== input.customer_ids.length) throw customerNotFound();
    const changed = rows.filter(row => row.group_id !== input.group_id);
    if (changed.length === 0) return { changed: 0 };
    const names = new Map((await client.query<{ id: string; name: string }>('SELECT id, name FROM pos_customer_group WHERE branch_id = $1 AND id = ANY($2::uuid[])',
      [auth.branchId, changed.map(row => row.group_id).filter(id => id !== null)])).rows.map(row => [row.id, row.name]));
    await client.query('UPDATE pos_customer SET group_id = $2, updated_by = $3 WHERE id = ANY($1::uuid[])',
      [changed.map(row => row.id), input.group_id, auth.userId]);
    for (const row of changed) {
      await appendMoneyAudit(client, auth, {
        entityType: 'CUSTOMER', entityId: row.id, action: 'UPDATE',
        before: { group_id: row.group_id, group_name: row.group_id === null ? null : names.get(row.group_id) ?? null },
        after: { group_id: input.group_id, group_name: group?.name ?? null },
      });
    }
    return { changed: changed.length };
  });
}
