import type { PoolClient } from 'pg';
import { AppError } from '../../errors.js';

/**
 * ADR-0016 D-02: a new record may not use an inactive brand or pack unit.
 * Checks the brand and the pack unit (UOM) of each referenced pack variant,
 * locking them FOR SHARE so they cannot be deactivated while the new record
 * is written. `label(i)` prefixes the message (e.g. "lines[0]: ").
 */
export async function assertPackBrandAndUnitActive(
  client: PoolClient, packVariantIds: string[], label: (index: number) => string = () => '',
): Promise<void> {
  const result = await client.query<{ id: string; brand_active: boolean; uom_active: boolean }>(
    `SELECT pv.id, b.active AS brand_active, u.active AS uom_active
     FROM pack_variant pv
     JOIN brand_master b ON b.id = pv.brand_id
     JOIN uom_master u ON u.id = pv.pack_uom_id
     WHERE pv.id = ANY($1::uuid[])
     FOR SHARE OF b, u`,
    [[...new Set(packVariantIds)]],
  );
  const byId = new Map(result.rows.map(row => [row.id, row]));
  packVariantIds.forEach((id, i) => {
    const row = byId.get(id);
    if (!row) return;
    if (!row.brand_active) throw new AppError(409, 'BRAND_INACTIVE', `${label(i)}brand is inactive`);
    if (!row.uom_active) throw new AppError(409, 'UOM_INACTIVE', `${label(i)}pack unit is inactive`);
  });
}
