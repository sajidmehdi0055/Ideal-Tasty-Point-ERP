import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { allowedLocationIds } from '../../inventory/persistence/kitchen-scope.js';
import type { LiveDataSource } from '../../notifications/application/stream-hub.js';
import type { LiveChange } from './visibility.js';

/** data_change / data_change_cursor reads of the stream (live data design 6.3), one indexed query each. */
export class PgLiveDataSource implements LiveDataSource {
  constructor(private readonly pool: Pool) {}

  async lastSeq(branchId: string): Promise<number> {
    const result = await this.pool.query<{ last_seq: string }>('SELECT last_seq FROM data_change_cursor WHERE branch_id = $1', [branchId]);
    return Number(result.rows[0]?.last_seq ?? 0);
  }

  async changesSince(branchId: string, seq: number, limit: number): Promise<LiveChange[]> {
    const result = await this.pool.query<Omit<LiveChange, 'seq'> & { seq: string }>(
      `SELECT branch_id, entity_type AS type, COALESCE(entity_id::text, entity_key) AS id, location_ids, view_permission, live_version::text AS version, seq, op, fields,
              department_id::text AS department_id, user_id::text AS user_id
       FROM data_change WHERE branch_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
      [branchId, seq, limit],
    );
    return result.rows.map(row => ({ ...row, seq: Number(row.seq) }));
  }

  kitchenSet(context: AuthContext): Promise<string[] | null> {
    return allowedLocationIds(this.pool, context);
  }
}
