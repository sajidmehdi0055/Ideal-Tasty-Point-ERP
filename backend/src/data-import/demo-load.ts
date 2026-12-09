import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import type { AuthContext } from '../auth/context.js';
import { effectivePermissions } from '../identity/domain/permissions.js';
import { decodeUtf8, readCsvTable } from './domain/csv.js';
import { exactKey } from './domain/evaluate.js';
import { IMPORT_KINDS, KIND_COLUMNS, type ImportKind } from './domain/kinds.js';
import { createImportService } from './persistence/compose.js';

/**
 * ADR-0017 D-02: demo data only ever goes into a database whose name ends in
 * _demo or _test, and (assertOnlyDemoData) that is empty or holds only demo data.
 */
export const DEMO_DATABASE_NAME = /_(demo|test)$/;

export class DemoLoadRefused extends Error {}

export function assertDemoDatabaseName(name: string): void {
  if (!DEMO_DATABASE_NAME.test(name)) {
    throw new DemoLoadRefused(`Refused: the database "${name}" does not end in _demo or _test. Demo data is only loaded into a demo or test database; nothing was changed.`);
  }
}

/** The records checked for non-demo data: the demo file and the column that holds the name. */
const BUSINESS_RECORDS = [
  { label: 'item', kind: 'items', column: 'item_name', sql: 'SELECT item_name AS name FROM item_master WHERE branch_id = $1 ORDER BY item_name', branchScoped: true },
  { label: 'supplier', kind: 'suppliers', column: 'name', sql: 'SELECT name FROM supplier_master ORDER BY name', branchScoped: false },
  { label: 'location', kind: 'locations', column: 'name', sql: 'SELECT name FROM stock_location WHERE branch_id = $1 ORDER BY name', branchScoped: true },
] as const;

/**
 * Refuses unless the database is empty or holds only demo data: every
 * existing item and location of the branch, and every supplier, must have a
 * name (case and surrounding spaces ignored) that appears in the demo files.
 * Anything else is business data the demo set did not create.
 */
export async function assertOnlyDemoData(pool: Pool, database: string, branchId: string, dataDir: string): Promise<void> {
  const found: string[] = [];
  for (const record of BUSINESS_RECORDS) {
    const csv = decodeUtf8(await readFile(join(dataDir, `${record.kind}.csv`)));
    const demoNames = new Set(readCsvTable(csv, KIND_COLUMNS[record.kind]).rows.map(row => exactKey(row.values[record.column] ?? '')));
    const rows = (await pool.query<{ name: string }>(record.sql, record.branchScoped ? [branchId] : [])).rows;
    for (const row of rows) if (!demoNames.has(exactKey(row.name))) found.push(`${record.label} "${row.name}"`);
  }
  if (found.length > 0) {
    const shown = found.slice(0, 5).join(', ');
    throw new DemoLoadRefused(`Refused: "${database}" already holds records that are not demo data (${found.length}: ${shown}${found.length > 5 ? ', …' : ''}). Demo data is only loaded into an empty database or one that holds only demo data; nothing was changed.`);
  }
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
  const database = (await options.pool.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '';
  assertDemoDatabaseName(database);

  const owner = (await options.pool.query<{ id: string; role: string; branch_id: string; active: boolean }>(
    'SELECT id, role, branch_id, active FROM app_user WHERE lower(username) = lower($1)', [options.ownerUsername],
  )).rows[0];
  if (!owner || owner.role !== 'OWNER' || !owner.active) {
    throw new DemoLoadRefused(`Refused: "${options.ownerUsername}" is not an active Owner in "${database}". Create one with npm run user:create-owner; nothing was changed.`);
  }
  const auth: AuthContext = {
    userId: owner.id, role: 'OWNER', branchId: owner.branch_id, permissions: new Set(effectivePermissions('OWNER', [], [])),
  };

  await assertOnlyDemoData(options.pool, database, owner.branch_id, options.dataDir);

  const service = createImportService(options.pool);
  const results: DemoLoadResult[] = [];
  log(`Loading demo data into "${database}" as Owner "${options.ownerUsername}" (branch ${owner.branch_id}).`);
  for (const kind of IMPORT_KINDS) {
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
