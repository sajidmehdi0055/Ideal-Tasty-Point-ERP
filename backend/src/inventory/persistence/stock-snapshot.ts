import type { Pool } from 'pg';

/**
 * Mahir 6.3 (docs/engineering/mahir-6.3-daily-movement-contract.md 3.2, 3.4): the maintenance side of the day-end stock
 * snapshot, for `npm run stock:snapshot`. Runs on the migration-owner connection (the runtime role may not EXECUTE the
 * diff). Never writes a ledger, audit or business row: `build` calls the same database function as the reports.
 */
export interface SnapshotDifference { branch_id: string; business_day: string; location_id: string; item_id: string; snapshot: string; ledger: string }

/** Every branch that has a stock location, or the one asked for. */
async function branches(pool: Pool, branch: string | undefined): Promise<string[]> {
  if (branch !== undefined) return [branch];
  return (await pool.query<{ branch_id: string }>('SELECT DISTINCT branch_id FROM stock_location ORDER BY branch_id')).rows.map(row => row.branch_id);
}

/**
 * Fills every missing day up to yesterday (366 days per call, each call its own transaction, so a long backlog commits as
 * it goes). Returns false when a branch could not be finished because older transactions were still open (settle rule
 * G-1) or another call held the branch's lock: run it again.
 */
export async function buildStockSnapshot(pool: Pool, options: { branch?: string | undefined; log: (line: string) => void; attempts?: number }): Promise<boolean> {
  let complete = true;
  for (const branch of await branches(pool, options.branch)) {
    let built = 0;
    let rebuilt: string | null = null;
    let through: string | null = null;
    let finished = false;
    for (let attempt = 0; attempt < (options.attempts ?? 10) && !finished;) {
      const row = (await pool.query<{ built_through: string | null; built_days: number; rebuilt_from: string | null; pending: boolean }>(
        `SELECT to_char(r.built_through, 'YYYY-MM-DD') AS built_through, r.built_days, to_char(r.rebuilt_from, 'YYYY-MM-DD') AS rebuilt_from,
                EXISTS (SELECT 1 FROM stock_location l JOIN LATERAL (SELECT 1 FROM stock_movement sm WHERE sm.location_id = l.id
                          AND sm.created_at >= COALESCE(((r.built_through + 1)::timestamp AT TIME ZONE 'Asia/Karachi'), '-infinity')
                          AND sm.created_at < ((clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date::timestamp AT TIME ZONE 'Asia/Karachi') LIMIT 1) x ON true
                        WHERE l.branch_id = $1) AS pending
         FROM inventory_stock_snapshot_refresh($1, 366) r`, [branch])).rows[0]!;
      built += row.built_days;
      rebuilt = rebuilt ?? row.rebuilt_from;
      through = row.built_through;
      if (row.built_days > 0) continue;
      if (!row.pending) finished = true;
      else {
        attempt += 1;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    options.log(`${branch}: built ${built} day(s)${rebuilt ? `, rebuilt from ${rebuilt}` : ''}; built through ${through ?? '(nothing yet)'}${finished ? '' : ' - NOT finished (older transactions open or another build running); run again'}`);
    complete &&= finished;
  }
  return complete;
}

/** Every built day of [from, to] where the snapshot differs from the ledger (empty = snapshot = ledger). Read-only. */
export async function verifyStockSnapshot(pool: Pool, options: { branch?: string | undefined; from?: string | undefined; to?: string | undefined }): Promise<SnapshotDifference[]> {
  const differences: SnapshotDifference[] = [];
  for (const branch of await branches(pool, options.branch)) {
    const result = await pool.query<Omit<SnapshotDifference, 'branch_id'>>(
      `SELECT to_char(business_day, 'YYYY-MM-DD') AS business_day, location_id, item_id, snapshot::text AS snapshot, ledger::text AS ledger
       FROM inventory_stock_snapshot_diff($1, COALESCE($2::date, '-infinity'::date), COALESCE($3::date, 'infinity'::date))`,
      [branch, options.from ?? null, options.to ?? null],
    );
    differences.push(...result.rows.map(row => ({ branch_id: branch, ...row })));
  }
  return differences;
}
