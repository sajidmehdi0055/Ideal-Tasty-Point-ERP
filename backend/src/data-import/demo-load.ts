import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import type { AuthContext } from '../auth/context.js';
import { effectivePermissions } from '../identity/domain/permissions.js';
import { decodeUtf8 } from './domain/csv.js';
import { IMPORT_KINDS, type ImportKind } from './domain/kinds.js';
import { createImportService } from './persistence/compose.js';

/** ADR-0017 D-02: demo data only ever goes into a database whose name ends in _demo or _test. */
export const DEMO_DATABASE_NAME = /_(demo|test)$/;

export class DemoLoadRefused extends Error {}

export function assertDemoDatabaseName(name: string): void {
  if (!DEMO_DATABASE_NAME.test(name)) {
    throw new DemoLoadRefused(`Refused: the database "${name}" does not end in _demo or _test. Demo data is only loaded into a demo or test database; nothing was changed.`);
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
