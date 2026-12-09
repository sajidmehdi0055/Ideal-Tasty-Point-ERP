import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { PackVariantRepository } from '../application/pack-variant-repository.js';
import type { PackVariant, PackVariantInput, PackVariantPatch } from '../domain/pack-variant.js';
import { appendPackVariantAudit } from './pack-variant-audit.js';
import { readerFor, withTransaction } from './transaction.js';

const PACK_VARIANT_COLUMNS = 'id, item_id, brand_id, pack_uom_id, conversion_factor, active, created_at, updated_at';
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

type PackVariantRow = Omit<PackVariant, 'created_at' | 'updated_at'> & { created_at: Date; updated_at: Date };

function toPackVariant(row: PackVariantRow): PackVariant {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

export class PgPackVariantRepository implements PackVariantRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: PackVariantInput, auth: AuthContext): Promise<PackVariant | null> {
    try {
      return await withTransaction(this.pool, async (client) => {
        // Pack Variant carries no branch_id of its own; branch ownership is
        // enforced here via the referenced item, never trusted from the client.
        const itemCheck = await client.query<{ branch_id: string; active: boolean }>(
          'SELECT branch_id, active FROM item_master WHERE id = $1 FOR SHARE',
          [input.item_id],
        );
        const itemRow = itemCheck.rows[0];
        if (!itemRow || itemRow.branch_id !== auth.branchId) return null;
        // ADR-0016 D-02: a new pack variant may not use an inactive item, brand or pack unit.
        const brand = await client.query<{ active: boolean }>('SELECT active FROM brand_master WHERE id = $1 FOR SHARE', [input.brand_id]);
        const uom = await client.query<{ active: boolean }>('SELECT active FROM uom_master WHERE id = $1 FOR SHARE', [input.pack_uom_id]);
        if (!brand.rows[0] || !uom.rows[0]) {
          throw new AppError(400, 'INVALID_REFERENCE', 'brand_id or pack_uom_id does not reference an existing row');
        }
        if (!itemRow.active) throw new AppError(409, 'ITEM_INACTIVE', 'A pack variant cannot be added to an inactive item');
        if (!brand.rows[0].active) throw new AppError(409, 'BRAND_INACTIVE', 'A pack variant cannot use an inactive brand');
        if (!uom.rows[0].active) throw new AppError(409, 'UOM_INACTIVE', 'A pack variant cannot use an inactive pack unit');

        const result = await client.query<PackVariantRow>(
          `INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor)
           VALUES ($1, $2, $3, $4, $5) RETURNING ${PACK_VARIANT_COLUMNS}`,
          [randomUUID(), input.item_id, input.brand_id, input.pack_uom_id, input.conversion_factor],
        );
        const row = result.rows[0];
        if (!row) throw new Error('Pack variant insert did not return a record');
        const packVariant = toPackVariant(row);
        await appendPackVariantAudit(client, auth, 'CREATE', null, packVariant);
        return packVariant;
      });
    } catch (error) {
      if (hasCode(error, UNIQUE_VIOLATION)) {
        throw new AppError(409, 'DUPLICATE_PACK_VARIANT', 'This exact item/brand/pack UOM/conversion combination already exists');
      }
      if (hasCode(error, FOREIGN_KEY_VIOLATION)) {
        throw new AppError(400, 'INVALID_REFERENCE', 'brand_id or pack_uom_id does not reference an existing row');
      }
      throw error;
    }
  }

  async update(id: string, input: PackVariantPatch, auth: AuthContext): Promise<PackVariant | null> {
    try {
      return await withTransaction(this.pool, async (client) => {
        const existing = await client.query<PackVariantRow>(
          `SELECT pv.id, pv.item_id, pv.brand_id, pv.pack_uom_id, pv.conversion_factor, pv.active, pv.created_at, pv.updated_at
           FROM pack_variant pv JOIN item_master im ON im.id = pv.item_id
           WHERE pv.id = $1 AND im.branch_id = $2 FOR UPDATE OF pv`,
          [id, auth.branchId],
        );
        const row = existing.rows[0];
        if (!row) return null;
        const before = toPackVariant(row);
        const result = await client.query<PackVariantRow>(
          `UPDATE pack_variant SET conversion_factor = $2, active = $3, updated_at = clock_timestamp()
           WHERE id = $1 RETURNING ${PACK_VARIANT_COLUMNS}`,
          [id, input.conversion_factor ?? before.conversion_factor, input.active ?? before.active],
        );
        const updated = result.rows[0];
        if (!updated) throw new Error('Locked pack variant update did not return a record');
        const after = toPackVariant(updated);
        await appendPackVariantAudit(client, auth, 'UPDATE', before, after);
        return after;
      });
    } catch (error) {
      if (hasCode(error, UNIQUE_VIOLATION)) {
        throw new AppError(409, 'DUPLICATE_PACK_VARIANT', 'This exact item/brand/pack UOM/conversion combination already exists');
      }
      throw error;
    }
  }

  async list(auth: AuthContext): Promise<PackVariant[]> {
    // Pack Variant carries no branch_id of its own; scope the read the same
    // way create/update do, via the referenced item's branch, so no cross-
    // branch pack variant can be listed.
    const result = await readerFor(this.pool).query<PackVariantRow>(
      `SELECT ${PACK_VARIANT_COLUMNS.split(', ').map(c => `pv.${c}`).join(', ')}
       FROM pack_variant pv JOIN item_master im ON im.id = pv.item_id
       WHERE im.branch_id = $1 ORDER BY pv.created_at`,
      [auth.branchId],
    );
    return result.rows.map(toPackVariant);
  }
}
