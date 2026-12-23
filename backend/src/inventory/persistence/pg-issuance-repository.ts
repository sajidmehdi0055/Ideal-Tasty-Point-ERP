import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { fieldOf } from '../../platform/pg-errors.js';
import { readItemUnitCosts } from '../application/item-cost-read-contract.js';
import type {
  DepartmentStockReport, DepartmentStockRow, StationCategoryPut, StationCategorySetup, StationStock, StationStockRow,
} from '../domain/issuance.js';
import { departmentStockSql } from './department-stock-sql.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { readerFor, withTransaction } from './transaction.js';

const FIGURES = ['opening', 'received', 'sold', 'production_used', 'wastage', 'sent_on', 'adjusted', 'closing'] as const;
const figureText = (alias: string) => FIGURES.map(name => `${alias}.${name}::numeric(18,6)::text AS ${name}`).join(', ');

const departmentNotFound = () => new AppError(404, 'POS_DEPARTMENT_NOT_FOUND', 'Department not found');
const stationOnly = () => new AppError(403, 'STATION_ONLY', 'Only a department screen sees its own stock');

/** Mahir 4.5 reads over the stock ledger (contract 4.3, 4.4) and the station-categories setup (4.5). */
export class PgIssuanceRepository {
  constructor(private readonly pool: Pool) {}

  /** 4.3: one location of the caller's branch (Kitchen scope applies; outside it, unknown or foreign = 404). */
  async departmentStock(locationId: string, dateFrom: string, dateTo: string, withCost: boolean, auth: AuthContext): Promise<DepartmentStockReport> {
    const db = readerFor(this.pool);
    const scope = await allowedLocationIds(db as Pool, auth);
    const place = await db.query<{ name: string; department_name: string | null }>(
      `SELECT l.name, d.name AS department_name FROM stock_location l
       LEFT JOIN pos_department d ON d.stock_location_id = l.id AND d.branch_id = l.branch_id
       WHERE l.id = $1 AND l.branch_id = $2`,
      [locationId, auth.branchId],
    );
    const found = place.rows[0];
    if (!found || (scope !== null && !scope.includes(locationId))) throw new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
    const result = await db.query<Omit<DepartmentStockRow, 'unit_cost' | 'closing_value'>>(
      `SELECT im.id::text AS item_id, im.item_code, im.item_name, um.name AS base_uom, cat.name AS category_name, ${figureText('s')}
       FROM (${departmentStockSql({ location: '$1', dateFrom: '$3', dateTo: '$4' })}) s
       JOIN item_master im ON im.id = s.item_id AND im.branch_id = $2
       JOIN uom_master um ON um.id = im.base_uom_id
       LEFT JOIN item_category cat ON cat.id = im.category_id
       ORDER BY lower(im.item_name), im.item_code, im.id`,
      [locationId, auth.branchId, dateFrom, dateTo],
    );
    const report: DepartmentStockReport = {
      location_id: locationId, location_name: found.name, department_name: found.department_name, date_from: dateFrom, date_to: dateTo,
      rows: result.rows,
    };
    if (!withCost) return report;
    // PKQ-181 (DEFAULT, OPEN-4): the current average (readItemUnitCosts); the products and their total are taken in SQL.
    const costs = await readItemUnitCosts(db, result.rows.map(row => row.item_id), auth.branchId);
    const unitCosts = result.rows.map(row => costs.get(row.item_id)?.unit_cost ?? null);
    const values = await db.query<{ v: (string | null)[] | null; total: string }>(
      `SELECT array_agg(round(t.c::numeric * t.u::numeric, 2)::numeric(20,2)::text ORDER BY t.n) AS v,
              COALESCE(sum(round(t.c::numeric * t.u::numeric, 2)), 0)::numeric(20,2)::text AS total
       FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t(c, u, n)`,
      [result.rows.map(row => row.closing), unitCosts],
    );
    const products = values.rows[0]!.v ?? [];
    report.rows = result.rows.map((row, i) => ({ ...row, unit_cost: unitCosts[i]!, closing_value: products[i] ?? null }));
    report.closing_value_total = values.rows[0]!.total;
    return report;
  }

  /**
   * 4.4: the station's own department (branch-checked) and its linked location, today (Karachi); the categories set for it,
   * or every item when none is set. Never a price, cost, value or location id.
   */
  async stationStock(departmentId: string, day: string, auth: AuthContext): Promise<StationStock> {
    const db = readerFor(this.pool);
    const department = await db.query<{ name: string; location_id: string | null; location_name: string | null; categories: number }>(
      `SELECT d.name, l.id AS location_id, l.name AS location_name, COALESCE(c.category_count, 0) AS categories
       FROM pos_department d
       LEFT JOIN stock_location l ON l.id = d.stock_location_id AND l.branch_id = d.branch_id
       LEFT JOIN station_stock_category_current c ON c.pos_department_id = d.id AND c.branch_id = d.branch_id
       WHERE d.id = $1 AND d.branch_id = $2`,
      [departmentId, auth.branchId],
    );
    const found = department.rows[0];
    if (!found) throw stationOnly();
    const answer = { department_name: found.name, location_name: found.location_name, day, categories_set: found.categories > 0 };
    if (!found.location_id) return { ...answer, location_name: null, rows: [] };
    const result = await db.query<StationStockRow>(
      `SELECT im.id::text AS item_id, im.item_name, im.name_ur AS item_name_ur, um.name AS base_uom, cat.name AS category_name,
              s.received::numeric(18,6)::text AS received_today,
              (s.sold + s.production_used + s.wastage)::numeric(18,6)::text AS used_today,
              s.closing::numeric(18,6)::text AS now
       FROM (${departmentStockSql({ location: '$1', dateFrom: '$3', dateTo: '$3' })}) s
       JOIN item_master im ON im.id = s.item_id AND im.branch_id = $2
       JOIN uom_master um ON um.id = im.base_uom_id
       LEFT JOIN item_category cat ON cat.id = im.category_id
       WHERE NOT $5::boolean OR im.category_id IN (
         SELECT sl.item_category_id FROM station_stock_category_current cc
         JOIN station_stock_category_line sl ON sl.version_id = cc.version_id
         WHERE cc.pos_department_id = $4 AND cc.branch_id = $2)
       ORDER BY lower(im.item_name), im.item_code, im.id`,
      [found.location_id, auth.branchId, day, departmentId, answer.categories_set],
    );
    return { ...answer, rows: result.rows };
  }

  /** 4.5 GET: 404 POS_DEPARTMENT_NOT_FOUND outside the branch. */
  async stationCategories(departmentId: string, auth: AuthContext): Promise<StationCategorySetup> {
    return readSetup(readerFor(this.pool), departmentId, auth.branchId);
  }

  /**
   * 4.5 PUT: under the department's lock (the guard's own), a stale version_no is 409 STATION_CATEGORIES_CHANGED; the same
   * set writes nothing; otherwise version_no + 1 with all its lines in this one transaction.
   */
  async saveStationCategories(departmentId: string, input: StationCategoryPut, auth: AuthContext): Promise<StationCategorySetup> {
    try {
      return await withTransaction(this.pool, async client => {
        const department = await client.query('SELECT 1 FROM pos_department WHERE id = $1 AND branch_id = $2', [departmentId, auth.branchId]);
        if (department.rowCount === 0) throw departmentNotFound();
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('station_stock_category:' || $1::text, 0))`, [departmentId]);
        const known = await client.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM item_category WHERE id = ANY($1::uuid[]) AND branch_id = $2', [input.category_ids, auth.branchId],
        );
        if (known.rows[0]!.n !== input.category_ids.length) throw new AppError(400, 'ITEM_CATEGORY_NOT_FOUND', 'Category not found');
        const before = await readSetup(client, departmentId, auth.branchId);
        if (before.version_no !== input.version_no) throw changed(before.version_no);
        const current = new Set(before.category_ids);
        if (input.category_ids.length === current.size && input.category_ids.every(id => current.has(id))) return before;
        const versionId = randomUUID();
        await client.query(
          `INSERT INTO station_stock_category_version (id, branch_id, pos_department_id, version_no, category_count, created_by, session_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [versionId, auth.branchId, departmentId, input.version_no + 1, input.category_ids.length, auth.userId, auth.sessionId ?? null],
        );
        if (input.category_ids.length > 0) {
          await client.query(
            `INSERT INTO station_stock_category_line (version_id, branch_id, item_category_id)
             SELECT $1, $2, unnest($3::uuid[])`,
            [versionId, auth.branchId, input.category_ids],
          );
        }
        return readSetup(client, departmentId, auth.branchId);
      });
    } catch (error) {
      throw mapGuardError(error);
    }
  }
}

const changed = (now: number) => new AppError(409, 'STATION_CATEGORIES_CHANGED', 'The categories were changed meanwhile; open them again', { version_no: now });

/** The guard's codes (message prefix) as the API answers them; the service checks first, these are the backstop. */
function mapGuardError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const message = fieldOf(error, 'message') ?? '';
  if (message.startsWith('STATION_CATEGORIES_CHANGED')) return new AppError(409, 'STATION_CATEGORIES_CHANGED', 'The categories were changed meanwhile; open them again');
  if (message.startsWith('ACTOR_INVALID')) return new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again');
  if (fieldOf(error, 'constraint') === 'station_stock_category_line_category_fk') return new AppError(400, 'ITEM_CATEGORY_NOT_FOUND', 'Category not found');
  return error;
}

async function readSetup(db: Pick<Pool, 'query'>, departmentId: string, branchId: string): Promise<StationCategorySetup> {
  const result = await db.query<{
    version_no: number | null; category_ids: string[] | null; categories: StationCategorySetup['categories'] | null;
    changed_by_name: string | null; changed_at: Date | null;
  }>(
    `SELECT c.version_no, u.display_name AS changed_by_name, c.created_at AS changed_at,
            (SELECT array_agg(l.item_category_id::text ORDER BY l.item_category_id) FROM station_stock_category_line l
             WHERE l.version_id = c.version_id) AS category_ids,
            (SELECT json_agg(json_build_object('id', ic.id, 'name', ic.name, 'active', ic.active) ORDER BY lower(ic.name), ic.id)
             FROM item_category ic WHERE ic.branch_id = d.branch_id
               AND (ic.active OR ic.id IN (SELECT l.item_category_id FROM station_stock_category_line l WHERE l.version_id = c.version_id))
            ) AS categories
     FROM pos_department d
     LEFT JOIN station_stock_category_current c ON c.pos_department_id = d.id AND c.branch_id = d.branch_id
     LEFT JOIN app_user u ON u.id = c.created_by
     WHERE d.id = $1 AND d.branch_id = $2`,
    [departmentId, branchId],
  );
  const row = result.rows[0];
  if (!row) throw departmentNotFound();
  return {
    department_id: departmentId, version_no: row.version_no ?? 0, category_ids: row.category_ids ?? [], categories: row.categories ?? [],
    changed_by_name: row.changed_by_name, changed_at: row.changed_at ? row.changed_at.toISOString() : null,
  };
}
