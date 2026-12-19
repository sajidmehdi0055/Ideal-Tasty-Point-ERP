import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool, QueryResult, QueryResultRow } from 'pg';
import type { AuthContext } from '../auth/context.js';
import { effectivePermissions } from '../identity/domain/permissions.js';
import { decodeUtf8, readCsvTable } from './domain/csv.js';
import { exactKey } from './domain/evaluate.js';
import { IMPORT_KINDS, isMenuImportKind, isRecipeImportKind, KIND_COLUMNS, type ImportKind } from './domain/kinds.js';
import { createImportService } from './persistence/compose.js';

/**
 * ADR-0017 D-02: demo data only ever goes into a database whose name ends in
 * _demo or _test, and (assertOnlyDemoData) that is empty or holds only demo data
 * in every branch, unit and brand.
 */
export const DEMO_DATABASE_NAME = /_(demo|test)$/;

export class DemoLoadRefused extends Error {}

export function assertDemoDatabaseName(name: string): void {
  if (!DEMO_DATABASE_NAME.test(name)) {
    throw new DemoLoadRefused(`Refused: the database "${name}" does not end in _demo or _test. Demo data is only loaded into a demo or test database; nothing was changed.`);
  }
}

/**
 * Units and brands the migrations themselves seed (202609180001_inventory_s02_uom_brand,
 * fixed UUIDs). They exist in every migrated database, so they count as allowed
 * even where the demo files do not list them. tests/unit/demo-load-guard.test.ts
 * checks these lists against the INSERT statements of every migration.
 */
export const MIGRATION_SEEDED_UNITS: readonly string[] = Object.freeze(
  ['KG', 'GRAM', 'LITER', 'ML', 'PCS', 'PACKET', 'BOX', 'BAG', 'TIN', 'CARTON', 'CRATE', 'BOTTLE'],
);
export const MIGRATION_SEEDED_BRANDS: readonly string[] = Object.freeze(['Generic / No Brand']);

/**
 * The records checked for non-demo data, in every branch: the demo file, the
 * column that holds the name, and the names the migrations seed.
 */
const BUSINESS_RECORDS = [
  { label: 'item', kind: 'items', column: 'item_name', sql: 'SELECT item_name AS name, branch_id FROM item_master ORDER BY branch_id, item_name', seeded: [] },
  { label: 'location', kind: 'locations', column: 'name', sql: 'SELECT name, branch_id FROM stock_location ORDER BY branch_id, name', seeded: [] },
  { label: 'supplier', kind: 'suppliers', column: 'name', sql: 'SELECT name, NULL::text AS branch_id FROM supplier_master ORDER BY name', seeded: [] },
  { label: 'unit', kind: 'units', column: 'name', sql: 'SELECT name, NULL::text AS branch_id FROM uom_master ORDER BY name', seeded: MIGRATION_SEEDED_UNITS },
  { label: 'brand', kind: 'brands', column: 'name', sql: 'SELECT name, NULL::text AS branch_id FROM brand_master ORDER BY name', seeded: MIGRATION_SEEDED_BRANDS },
] as const;

/** Anything with a `query` method: a Pool, or one client (tests run the check inside a transaction). */
export interface Queryable {
  query<R extends QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<R>>;
}

/**
 * Refuses unless the database is empty or holds only demo data: every item
 * and location of **every** branch, every supplier, and every unit and brand
 * must have a name (case and surrounding spaces ignored) that appears in the
 * demo files or, for units and brands, among the rows the migrations seed.
 * Anything else is business data the demo set did not create.
 */
export async function assertOnlyDemoData(db: Queryable, database: string, dataDir: string): Promise<void> {
  const found: string[] = [];
  for (const record of BUSINESS_RECORDS) {
    const csv = decodeUtf8(await readFile(join(dataDir, `${record.kind}.csv`)));
    const allowed = new Set([
      ...readCsvTable(csv, KIND_COLUMNS[record.kind]).rows.map(row => exactKey(row.values[record.column] ?? '')),
      ...record.seeded.map(name => exactKey(name)),
    ]);
    const rows = (await db.query<{ name: string; branch_id: string | null }>(record.sql)).rows;
    for (const row of rows) {
      if (!allowed.has(exactKey(row.name))) found.push(`${record.label} "${row.name}"${row.branch_id === null ? '' : ` (branch ${row.branch_id})`}`);
    }
  }
  if (found.length > 0) {
    const shown = found.slice(0, 5).join(', ');
    throw new DemoLoadRefused(`Refused: "${database}" already holds records that are not demo data (${found.length}: ${shown}${found.length > 5 ? ', …' : ''}). Demo data is only loaded into an empty database or one that holds only demo data; nothing was changed.`);
  }
}

/** The connected database's name, refused (DemoLoadRefused) unless it ends in _demo or _test. */
export async function demoDatabaseName(db: Queryable): Promise<string> {
  const database = (await db.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '';
  assertDemoDatabaseName(database);
  return database;
}

/**
 * The named user as an Owner context (every permission) for the demo scripts'
 * audit rows; refused (DemoLoadRefused) unless the user is an active Owner.
 */
export async function demoOwnerContext(db: Queryable, ownerUsername: string, database: string): Promise<AuthContext> {
  const owner = (await db.query<{ id: string; role: string; branch_id: string; active: boolean }>(
    'SELECT id, role, branch_id, active FROM app_user WHERE lower(username) = lower($1)', [ownerUsername],
  )).rows[0];
  if (!owner || owner.role !== 'OWNER' || !owner.active) {
    throw new DemoLoadRefused(`Refused: "${ownerUsername}" is not an active Owner in "${database}". Create one with npm run user:create-owner; nothing was changed.`);
  }
  return { userId: owner.id, role: 'OWNER', branchId: owner.branch_id, permissions: new Set(effectivePermissions('OWNER', [], [])) };
}

export interface DemoLoadResult {
  kind: ImportKind;
  rows_total: number;
  new: number;
  already_exists: number;
  duplicate_in_file: number;
  /** Set when the file had new rows and was committed. */
  batch_id?: string;
}

/**
 * Loads backend/demo-data/<kind>.csv in ADR-0017 order through the import
 * service (preview, then commit with the preview's checksum), as the given
 * active Owner: the audit rows and import_batch rows name that Owner. Stops at
 * the first file with errors or possible duplicates (earlier files stay
 * committed; each file is all-or-nothing). Files with nothing new are skipped.
 */
export async function loadDemoData(options: {
  pool: Pool; ownerUsername: string; dataDir: string; log?: (line: string) => void;
}): Promise<DemoLoadResult[]> {
  const log = options.log ?? (() => {});
  const database = await demoDatabaseName(options.pool);
  const auth = await demoOwnerContext(options.pool, options.ownerUsername, database);

  await assertOnlyDemoData(options.pool, database, options.dataDir);

  const service = createImportService(options.pool);
  const results: DemoLoadResult[] = [];
  log(`Loading demo data into "${database}" as Owner "${options.ownerUsername}" (branch ${auth.branchId}).`);
  // The demo set has no menu and no recipes: the recipe kinds of Mahir 5.2 and the menu kinds of 3.7 have no demo file.
  for (const kind of IMPORT_KINDS.filter(kind => !isRecipeImportKind(kind) && !isMenuImportKind(kind))) {
    const fileName = `${kind}.csv`;
    const csv = decodeUtf8(await readFile(join(options.dataDir, fileName)));
    const preview = await service.preview({ kind, file_name: fileName, csv }, auth);
    const { summary } = preview;
    const blocking = preview.rows.filter(row => row.status === 'ERROR' || row.status === 'POSSIBLE_DUPLICATE');
    if (blocking.length > 0) {
      const lines = blocking.slice(0, 20).map(row => `  row ${row.row} ${row.status}: ${row.issues.map(issue => `${issue.field ?? 'row'}: ${issue.message}`).join('; ')}`);
      throw new Error(`${fileName}: ${blocking.length} row(s) need attention; this file and the ones after it were not imported:\n${lines.join('\n')}`);
    }
    const result: DemoLoadResult = {
      kind, rows_total: summary.total, new: summary.new, already_exists: summary.already_exists, duplicate_in_file: summary.duplicate_in_file,
    };
    if (summary.new > 0) {
      const batch = await service.commit({ kind, file_name: fileName, csv, checksum: preview.checksum }, auth);
      result.batch_id = batch.id;
    }
    log(`${fileName}: ${summary.total} rows, ${summary.new} new, ${summary.already_exists} already existed, ${summary.duplicate_in_file} duplicate in file${summary.new > 0 ? ' (imported)' : ' (nothing to import)'}`);
    results.push(result);
  }
  return results;
}
