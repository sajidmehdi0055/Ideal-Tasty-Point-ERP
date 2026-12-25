import type { Pool } from 'pg';

/**
 * Mahir 4.7 (PKQ-204, docs/engineering/mahir-4.7-closing-contract.md 9): posting a count needs a reason on every line
 * with a difference. Tests of other slices that post a count give each such line the seeded "Ginti ki ghalti"
 * (COUNT_ERROR, both directions) of the count's branch, read as the schema owner. Returns the `reasons` part of the
 * finalise body (nothing when no line has a difference); the 4.7 rules are tested in mahir-4.7-closing-postgres.test.ts.
 */
export async function countErrorReasons(admin: Pool, countId: string): Promise<{ reasons?: { line_id: string; reason_id: string; note: null }[] }> {
  const branch = (await admin.query<{ branch_id: string }>(
    'SELECT sl.branch_id FROM stock_count sc JOIN stock_location sl ON sl.id = sc.location_id WHERE sc.id = $1', [countId])).rows[0]!.branch_id;
  await admin.query('SELECT inventory_seed_count_reasons($1)', [branch]);
  const reason = (await admin.query<{ id: string }>(
    "SELECT id FROM stock_count_reason WHERE branch_id = $1 AND seed_code = 'COUNT_ERROR'", [branch])).rows[0]!.id;
  const lines = (await admin.query<{ id: string }>(
    'SELECT id FROM stock_count_line WHERE stock_count_id = $1 AND counted_quantity - book_at_count <> 0 ORDER BY line_no', [countId])).rows;
  return lines.length === 0 ? {} : { reasons: lines.map(line => ({ line_id: line.id, reason_id: reason, note: null })) };
}
