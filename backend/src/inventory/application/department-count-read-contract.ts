import type { PoolClient } from 'pg';

/**
 * Inventory's count-state read contract for POS (docs/engineering/pos-6-contract.md
 * 7.3, R-108): for each given location of the branch, its name and the newest
 * stock count created at or after `since` (CANCELLED ignored), or null. Names
 * and states only: never a quantity. POS calls it for the day-close reminder.
 */
export interface LocationCountState {
  location_id: string;
  location_name: string;
  count: { count_number: string; status: 'COUNTING' | 'SUBMITTED' | 'FINALISED' } | null;
}

export async function readCountStateForLocations(
  db: Pick<PoolClient, 'query'>, branchId: string, locationIds: string[], since: string,
): Promise<LocationCountState[]> {
  if (locationIds.length === 0) return [];
  const rows = (await db.query<{ location_id: string; location_name: string; count_number: string | null; status: 'COUNTING' | 'SUBMITTED' | 'FINALISED' | null }>({
    name: 'pos6-count-state',
    text: `SELECT l.id AS location_id, l.name AS location_name, c.count_number, c.status
           FROM stock_location l
           LEFT JOIN LATERAL (SELECT sc.count_number, sc.status FROM stock_count sc
                              WHERE sc.location_id = l.id AND sc.status <> 'CANCELLED' AND sc.created_at >= $3::timestamptz
                              ORDER BY sc.created_at DESC, sc.id DESC LIMIT 1) c ON true
           WHERE l.id = ANY($1::uuid[]) AND l.branch_id = $2
           ORDER BY lower(l.name), l.id`,
    values: [[...new Set(locationIds)], branchId, since],
  })).rows;
  return rows.map(row => ({
    location_id: row.location_id, location_name: row.location_name,
    count: row.count_number === null ? null : { count_number: row.count_number, status: row.status! },
  }));
}
