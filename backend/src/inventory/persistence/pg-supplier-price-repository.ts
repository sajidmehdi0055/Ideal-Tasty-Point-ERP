import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { fieldOf } from '../../platform/pg-errors.js';
import type { LedgerRetry } from '../application/supplier-ledger-repository.js';
import type { SupplierPriceRepository } from '../application/supplier-price-repository.js';
import {
  invalidPrice, type InForceRates, type PriceHistory, type PriceList, type PriceRow, type PriceState, type PriceView, type SupplierPriceInForceQuery,
  type SupplierPriceInput, type SupplierPriceKey, type SupplierPriceListQuery,
} from '../domain/supplier-price.js';
import { readActor } from './actor-row.js';
import { readerFor, withTransaction } from './transaction.js';

/**
 * Mahir parity slice 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 2, 3, 4). "Which rate when" is read
 * only from the view supplier_price_period through AGREED_IN_FORCE; every difference is made by PostgreSQL. A write is
 * one insert-only version: request lock → the first record of the same key → the acting user's row → the key's lock
 * (the guard's) → the checks of contract 4 → the insert. The guard repeats the checks; the database writes the audit row.
 */
type Db = Pick<PoolClient, 'query'>;

/** Today in Asia/Karachi (the business day). */
export const KARACHI_TODAY = "(now() AT TIME ZONE 'Asia/Karachi')::date";
/** D-1: version `p` (a supplier_price_period row) is the one in force on `day`; with p.rate NULL there is no agreed rate that day. */
export const AGREED_IN_FORCE = (p: string, day: string) =>
  `(NOT ${p}.replaced AND ${p}.start_date <= ${day} AND (${p}.end_date IS NULL OR ${day} < ${p}.end_date))`;

const RAISED = 'P0001';
const supplierNotFound = () => new AppError(404, 'SUPPLIER_NOT_FOUND', 'Supplier not found');
const packNotFound = () => new AppError(404, 'PACK_VARIANT_NOT_FOUND', 'Pack not found');
const supplierInactive = () => new AppError(409, 'SUPPLIER_INACTIVE', 'This supplier is switched off; no new rate can be set');
const packInactive = () => new AppError(409, 'PACK_INACTIVE', 'This item or pack is switched off; no new rate can be set');
const priceChanged = (current: number) => new AppError(409, 'SUPPLIER_PRICE_CHANGED', 'The rate was changed meanwhile; look at it again',
  { current_version: current });
const notInForce = () => new AppError(409, 'SUPPLIER_PRICE_NOT_IN_FORCE', 'No agreed rate is in force on that date; nothing to stop');
const ownerManagerOnly = () => new AppError(403, 'FORBIDDEN', 'Only an Owner or a Manager can do this');

/** The guard's message prefixes (migration 202612310400 part 3) as the API's errors; the raw text is never sent. */
const GUARD_ERRORS: Readonly<Record<string, (message: string) => AppError>> = {
  SUPPLIER_PRICE_OWNER_MANAGER_ONLY: ownerManagerOnly,
  PACK_VARIANT_NOT_FOUND: packNotFound,
  SUPPLIER_PRICE_DATE_IN_PAST: () => invalidPrice('DATE_IN_PAST'),
  SUPPLIER_PRICE_DATE_TOO_FAR: () => invalidPrice('DATE_TOO_FAR'),
  SUPPLIER_PRICE_CHANGED: message => priceChanged(Number(/\(version (\d+) now\)/.exec(message)?.[1] ?? 0)),
  SUPPLIER_INACTIVE: supplierInactive,
  PACK_INACTIVE: packInactive,
  SUPPLIER_PRICE_NOT_IN_FORCE: notInForce,
  ACTOR_INVALID: () => new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again'),
};

export function mapPriceGuard(error: unknown): unknown {
  if (fieldOf(error, 'code') !== RAISED) return error;
  const message = fieldOf(error, 'message') ?? '';
  const prefix = /^([A-Z_]+):/.exec(message)?.[1];
  return prefix !== undefined && Object.hasOwn(GUARD_ERRORS, prefix) ? GUARD_ERRORS[prefix]!(message) : error;
}

interface PriceDbRow {
  id: string; supplier_id: string; supplier_name: string; supplier_active: boolean; item_id: string; item_code: string; item_name: string;
  pack_id: string; brand_id: string; brand_name: string; uom_name: string; conversion_factor: string; version_no: number; current_version: number;
  rate: string | null; start_date: string; end_date: string | null; state: PriceState; upcoming_start: string | null; upcoming_rate: string | null;
  bill_rate: string | null; bill_date: string | null; difference: string | null; note: string | null; created_by_name: string | null;
  created_role: string; created_at: Date;
}

export const ymd = (column: string) => `to_char(${column}, 'YYYY-MM-DD')`;

interface RowsQuery { view: PriceView | 'HISTORY'; item_id?: string | undefined; supplier_id?: string | undefined; pack_variant_id?: string | undefined; limit?: number }

/**
 * The rows of the price list (contract 4). TODAY: per key the version in force today if it has a rate, else its next
 * upcoming rate; DIFFERENT: of those, the ones whose last bill differs; ALL: every version; HISTORY: every version of one
 * key, newest version first. Branch as `$1`, the period from supplier_price_period only.
 */
async function priceRows(db: Db, branchId: string, query: RowsQuery): Promise<{ today: string; rows: PriceRow[] }> {
  const params: unknown[] = [branchId];
  const at = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const where = ['p.branch_id = $1'];
  if (query.item_id) where.push(`p.item_id = ${at(query.item_id)}::uuid`);
  if (query.supplier_id) where.push(`p.supplier_id = ${at(query.supplier_id)}::uuid`);
  if (query.pack_variant_id) where.push(`p.pack_variant_id = ${at(query.pack_variant_id)}::uuid`);
  const today = query.view === 'TODAY' || query.view === 'DIFFERENT';
  const picked = today
    ? `SELECT * FROM (SELECT r.*, row_number() OVER (PARTITION BY r.supplier_id, r.pack_variant_id ORDER BY r.state = 'IN_FORCE' DESC, r.start_date) AS pick
         FROM r WHERE r.rate IS NOT NULL AND r.state IN ('IN_FORCE', 'UPCOMING')) x WHERE x.pick = 1`
    : 'SELECT * FROM r';
  const order = query.view === 'HISTORY'
    ? 'x.version_no DESC'
    : 'lower(im.item_name), im.id, lower(b.name), lower(pu.name), pv.conversion_factor, pv.id, lower(sm.name), sm.id, x.start_date DESC, x.version_no DESC';
  const result = await db.query<PriceDbRow & { today: string }>(
    `WITH t AS (SELECT ${KARACHI_TODAY} AS today),
     r AS (
       SELECT p.*, t.today,
              CASE WHEN p.replaced THEN 'REPLACED' WHEN ${AGREED_IN_FORCE('p', 't.today')} THEN 'IN_FORCE'
                   WHEN p.start_date > t.today THEN 'UPCOMING' ELSE 'OLD' END AS state
       FROM supplier_price_period p CROSS JOIN t WHERE ${where.join(' AND ')})
     SELECT x.id, sm.id AS supplier_id, sm.name AS supplier_name, sm.active AS supplier_active, im.id AS item_id, im.item_code, im.item_name,
            pv.id AS pack_id, b.id AS brand_id, b.name AS brand_name, pu.name AS uom_name, pv.conversion_factor::text AS conversion_factor,
            x.version_no, (SELECT max(c.version_no) FROM supplier_price c WHERE c.branch_id = x.branch_id AND c.supplier_id = x.supplier_id
                             AND c.pack_variant_id = x.pack_variant_id) AS current_version,
            x.rate::text AS rate, ${ymd('x.start_date')} AS start_date, ${ymd('x.end_date')} AS end_date, x.state,
            ${ymd('nx.start_date')} AS upcoming_start, nx.rate::text AS upcoming_rate,
            lb.rate::text AS bill_rate, ${ymd('lb.purchase_date')} AS bill_date,
            CASE WHEN x.rate IS NULL OR lb.rate IS NULL THEN NULL ELSE (lb.rate - x.rate)::text END AS difference,
            x.note, u.display_name AS created_by_name, x.created_role, x.created_at, ${ymd('x.today')} AS today
     FROM (${picked}) x
     JOIN supplier_master sm ON sm.id = x.supplier_id
     JOIN item_master im ON im.id = x.item_id
     JOIN pack_variant pv ON pv.id = x.pack_variant_id
     JOIN brand_master b ON b.id = pv.brand_id
     JOIN uom_master pu ON pu.id = pv.pack_uom_id
     LEFT JOIN app_user u ON u.id = x.created_by
     LEFT JOIN supplier_price_period nx ON ${today ? 'TRUE' : 'FALSE'} AND x.state = 'IN_FORCE' AND nx.branch_id = x.branch_id
       AND nx.supplier_id = x.supplier_id AND nx.pack_variant_id = x.pack_variant_id AND NOT nx.replaced AND nx.start_date = x.end_date
     LEFT JOIN LATERAL (
       SELECT pr.rate, pr.purchase_date FROM purchase_record pr
       WHERE NOT x.replaced AND pr.supplier_id = x.supplier_id AND pr.pack_variant_id = x.pack_variant_id
         AND pr.purchase_date >= x.start_date AND (x.end_date IS NULL OR pr.purchase_date < x.end_date)
       ORDER BY pr.purchase_date DESC, pr.created_at DESC, pr.id DESC LIMIT 1) lb ON TRUE
     ${query.view === 'DIFFERENT' ? 'WHERE lb.rate IS NOT NULL AND lb.rate <> x.rate' : ''}
     ORDER BY ${order}${query.limit === undefined ? '' : ` LIMIT ${at(query.limit)}`}`,
    params,
  );
  const todayText = result.rows[0]?.today ?? (await db.query<{ today: string }>(`SELECT ${ymd(KARACHI_TODAY)} AS today`)).rows[0]!.today;
  return { today: todayText, rows: result.rows.map(row => toRow(row, today)) };
}

function toRow(row: PriceDbRow, todayView: boolean): PriceRow {
  return {
    id: row.id,
    supplier: { id: row.supplier_id, name: row.supplier_name, active: row.supplier_active },
    item: { id: row.item_id, code: row.item_code, name: row.item_name },
    pack: { id: row.pack_id, brand: { id: row.brand_id, name: row.brand_name }, uom_name: row.uom_name, conversion_factor: row.conversion_factor },
    version_no: row.version_no, current_version: row.current_version, kind: row.rate === null ? 'STOP' : 'RATE', rate: row.rate,
    start_date: row.start_date, end_date: row.end_date, state: row.state,
    upcoming: todayView && row.upcoming_start !== null ? { rate: row.upcoming_rate, start_date: row.upcoming_start } : null,
    last_bill: row.bill_rate !== null && row.bill_date !== null ? { rate: row.bill_rate, date: row.bill_date } : null,
    difference: row.difference, note: row.note,
    created: { name: row.created_by_name, role: row.created_role, at: row.created_at.toISOString() },
  };
}

interface KeyFacts {
  supplier: PriceHistory['supplier']; item: PriceHistory['item']; pack: PriceHistory['pack']; pack_active: boolean; item_active: boolean;
}

/** The supplier and the pack of a key, the pack of the caller's branch only; 404 otherwise. `lock`: FOR SHARE (a write). */
async function keyFacts(db: Db, key: SupplierPriceKey, branchId: string, lock: boolean): Promise<KeyFacts> {
  const share = lock ? ' FOR SHARE' : '';
  const supplier = (await db.query<{ id: string; name: string; active: boolean }>(
    `SELECT id, name, active FROM supplier_master WHERE id = $1${share}`, [key.supplier_id])).rows[0];
  if (!supplier) throw supplierNotFound();
  const pack = (await db.query<{
    id: string; item_id: string; item_code: string; item_name: string; item_active: boolean; pack_active: boolean; brand_id: string; brand_name: string;
    uom_name: string; conversion_factor: string;
  }>(
    `SELECT pv.id, im.id AS item_id, im.item_code, im.item_name, im.active AS item_active, pv.active AS pack_active, b.id AS brand_id, b.name AS brand_name,
            pu.name AS uom_name, pv.conversion_factor::text AS conversion_factor
     FROM pack_variant pv JOIN item_master im ON im.id = pv.item_id JOIN brand_master b ON b.id = pv.brand_id JOIN uom_master pu ON pu.id = pv.pack_uom_id
     WHERE pv.id = $1 AND im.branch_id = $2${lock ? ' FOR SHARE OF pv, im' : ''}`,
    [key.pack_variant_id, branchId])).rows[0];
  if (!pack) throw packNotFound();
  return {
    supplier, item: { id: pack.item_id, code: pack.item_code, name: pack.item_name },
    pack: { id: pack.id, brand: { id: pack.brand_id, name: pack.brand_name }, uom_name: pack.uom_name, conversion_factor: pack.conversion_factor },
    pack_active: pack.pack_active, item_active: pack.item_active,
  };
}

async function historyOf(db: Db, key: SupplierPriceKey, branchId: string, facts?: KeyFacts): Promise<PriceHistory> {
  const { supplier, item, pack } = facts ?? await keyFacts(db, key, branchId, false);
  const { rows } = await priceRows(db, branchId, { view: 'HISTORY', ...key });
  const inForce = rows.find(row => row.state === 'IN_FORCE' && row.rate !== null);
  return {
    supplier, item, pack, current_version: rows[0]?.current_version ?? 0,
    in_force_today: inForce ? { rate: inForce.rate!, start_date: inForce.start_date } : null, versions: rows,
  };
}

export class PgSupplierPriceRepository implements SupplierPriceRepository {
  constructor(private readonly pool: Pool) {}

  async list(query: SupplierPriceListQuery, max: number, auth: AuthContext): Promise<PriceList> {
    return priceRows(readerFor(this.pool), auth.branchId, { ...query, limit: max + 1 });
  }

  history(key: SupplierPriceKey, auth: AuthContext): Promise<PriceHistory> {
    return historyOf(readerFor(this.pool), key, auth.branchId);
  }

  async inForce(query: SupplierPriceInForceQuery, auth: AuthContext): Promise<InForceRates> {
    const result = await readerFor(this.pool).query<{ day: string; pack_variant_id: string | null; rate: string | null; start_date: string | null }>(
      `WITH d AS (SELECT COALESCE($3::date, ${KARACHI_TODAY}) AS day)
       SELECT ${ymd('d.day')} AS day, p.pack_variant_id, p.rate::text AS rate, ${ymd('p.start_date')} AS start_date
       FROM d LEFT JOIN supplier_price_period p ON p.branch_id = $1 AND p.supplier_id = $2 AND p.pack_variant_id = ANY($4::uuid[])
         AND ${AGREED_IN_FORCE('p', 'd.day')} AND p.rate IS NOT NULL
       ORDER BY p.pack_variant_id`,
      [auth.branchId, query.supplier_id, query.date ?? null, query.pack_variant_id],
    );
    return {
      date: result.rows[0]!.day,
      rates: result.rows.filter(row => row.pack_variant_id !== null)
        .map(row => ({ pack_variant_id: row.pack_variant_id!, rate: row.rate!, start_date: row.start_date! })),
    };
  }

  async save(input: SupplierPriceInput, retry: LedgerRetry, auth: AuthContext): Promise<PriceHistory> {
    try {
      return await withTransaction(this.pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
          [JSON.stringify(['supplier_price', auth.branchId, auth.userId, retry.key])]);
        const previous = (await client.query<{ supplier_id: string; pack_variant_id: string; request_hash: string }>(
          'SELECT supplier_id, pack_variant_id, request_hash FROM supplier_price WHERE branch_id = $1 AND created_by = $2 AND request_key = $3',
          [auth.branchId, auth.userId, retry.key])).rows[0];
        if (previous) {
          assertSameRequest(previous.request_hash, retry.hash);
          return historyOf(client, previous, auth.branchId);
        }
        const actor = await readActor(client, auth, { lock: true });
        if (actor.role !== 'OWNER' && actor.role !== 'MANAGER') throw ownerManagerOnly();
        const facts = await keyFacts(client, input, auth.branchId, true);
        await client.query('SELECT inventory_lock_supplier_ledger($1)',
          [`supplier_price:${auth.branchId}:${input.supplier_id}:${input.pack_variant_id}`]);
        const state = (await client.query<{ current_version: number; in_past: boolean; too_far: boolean; in_force: boolean }>(
          `WITH d AS (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date AS today)
           SELECT (SELECT COALESCE(max(version_no), 0) FROM supplier_price WHERE branch_id = $1 AND supplier_id = $2 AND pack_variant_id = $3) AS current_version,
                  $4::date < d.today AS in_past, $4::date > d.today + 366 AS too_far,
                  EXISTS (SELECT 1 FROM supplier_price_period p WHERE p.branch_id = $1 AND p.supplier_id = $2 AND p.pack_variant_id = $3
                            AND ${AGREED_IN_FORCE('p', '$4::date')} AND p.rate IS NOT NULL) AS in_force
           FROM d`,
          [auth.branchId, input.supplier_id, input.pack_variant_id, input.start_date])).rows[0]!;
        if (state.current_version !== input.expected_version) throw priceChanged(state.current_version);
        if (state.in_past) throw invalidPrice('DATE_IN_PAST');
        if (state.too_far) throw invalidPrice('DATE_TOO_FAR');
        if (input.rate !== null) {
          if (!facts.supplier.active) throw supplierInactive();
          if (!facts.pack_active || !facts.item_active) throw packInactive();
        } else if (!state.in_force) {
          throw notInForce();
        }
        await client.query(
          `INSERT INTO supplier_price (id, branch_id, supplier_id, pack_variant_id, version_no, rate, start_date, note, created_by, request_key, request_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [randomUUID(), auth.branchId, input.supplier_id, input.pack_variant_id, input.expected_version + 1, input.rate, input.start_date,
            input.note ?? null, actor.id, retry.key, retry.hash],
        );
        return historyOf(client, input, auth.branchId, facts);
      });
    } catch (error) {
      throw mapPriceGuard(error);
    }
  }
}
