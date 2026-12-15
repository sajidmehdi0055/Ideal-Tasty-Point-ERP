import type { PoolClient } from 'pg';

/**
 * Inventory's location read contract for POS (docs/engineering/rcp-1-prd-0-contract.md
 * 6.2, MODULE-BOUNDARIES "From POS-6: Inventory's read contract of active
 * locations (to link a department)", brought forward to RCP-1, RP-3). POS
 * calls it inside its own department-link transaction: one row read FOR
 * SHARE, so the location cannot be switched off before the link commits.
 * Null for an unknown location or one of another branch. POS never reads a
 * balance.
 */
export interface LocationForDepartmentLink {
  id: string;
  name: string;
  location_type: string;
  active: boolean;
}

export async function readLocationForDepartmentLink(
  db: Pick<PoolClient, 'query'>, locationId: string, branchId: string,
): Promise<LocationForDepartmentLink | null> {
  const result = await db.query<LocationForDepartmentLink>(
    'SELECT id, name, location_type, active FROM stock_location WHERE id = $1 AND branch_id = $2 FOR SHARE',
    [locationId, branchId],
  );
  return result.rows[0] ?? null;
}

/** POS-6 (pos-6-contract.md 7.4): location names by id (only the branch's rows; no balance). For the day report's department links. */
export async function readLocationNames(db: Pick<PoolClient, 'query'>, ids: string[], branchId: string): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = (await db.query<{ id: string; name: string }>('SELECT id, name FROM stock_location WHERE id = ANY($1::uuid[]) AND branch_id = $2', [unique, branchId])).rows;
  return new Map(rows.map(row => [row.id, row.name]));
}
