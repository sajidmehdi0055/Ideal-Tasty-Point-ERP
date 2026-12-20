import type { PoolClient } from 'pg';
import type { AppError } from '../../errors.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * Q-2, answered PKQ-122 (2026-12-19, "Hone do, warning dikhao"; mahir-5.4-production-contract.md 1.7,
 * mahir-5.5-wastage-contract.md 1.5): the ONE switch of the below-zero rule
 * shared by production inputs (5.4, PRODUCTION_INPUT) and wastage (5.5, WASTAGE). CONFIRMED true: such a movement may
 * take a balance below zero, with a warning on the form ("Stock abhi" for stock.view holders), as SALE (ADR-0025).
 * If the owner answers "refuse": set false here (both slices then answer their 409 …_STOCK_SHORT) and drop the two
 * types from the NOT IN phrase of inventory_validate_stock_movement by a migration (the database backstop).
 */
export const OUTFLOW_BELOW_ZERO_ALLOWED: boolean = true;

export interface OutflowLine { itemId: string; quantityBase: string }
export interface OutflowShort { item_id: string; balance: string; quantity_base: string }

/**
 * The below-zero check of an outflow at one location, called under the pair locks: nothing while
 * OUTFLOW_BELOW_ZERO_ALLOWED; otherwise the lines whose balance is smaller than what goes out are given to `refuse`
 * (the caller's own 409) and that error is thrown.
 */
export async function checkOutflowStock(db: Db, locationId: string, lines: readonly OutflowLine[],
  refuse: (short: OutflowShort[]) => AppError): Promise<void> {
  if (OUTFLOW_BELOW_ZERO_ALLOWED) return;
  await refuseShortOutflow(db, locationId, lines, refuse);
}

/**
 * The check itself, always applied (Mahir 4.3 D-9: a purchase return never takes a balance below zero, whatever
 * OUTFLOW_BELOW_ZERO_ALLOWED says). Lines of the same item are added up by the caller.
 */
export async function refuseShortOutflow(db: Db, locationId: string, lines: readonly OutflowLine[],
  refuse: (short: OutflowShort[]) => AppError): Promise<void> {
  if (lines.length === 0) return;
  const short = (await db.query<OutflowShort>(
    `SELECT l.item_id::text AS item_id, trim_scale(COALESCE(b.balance, 0))::text AS balance, trim_scale(l.q)::text AS quantity_base
     FROM unnest($2::uuid[], $3::numeric[]) AS l(item_id, q)
     LEFT JOIN LATERAL (SELECT sum(sm.quantity_delta) AS balance FROM stock_movement sm WHERE sm.item_id = l.item_id AND sm.location_id = $1) b ON true
     WHERE COALESCE(b.balance, 0) < l.q ORDER BY l.item_id`,
    [locationId, lines.map(line => line.itemId), lines.map(line => line.quantityBase)],
  )).rows;
  if (short.length > 0) throw refuse(short);
}
