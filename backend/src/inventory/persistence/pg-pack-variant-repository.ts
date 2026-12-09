import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { PackVariantRepository } from '../application/pack-variant-repository.js';
import { likePattern } from '../domain/paging.js';
import type {
  PackVariant, PackVariantInput, PackVariantListFilter, PackVariantPatch, PackVariantView,
} from '../domain/pack-variant.js';
import { appendPackVariantAudit } from './pack-variant-audit.js';
import { readerFor, withTransaction } from './transaction.js';

const PACK_VARIANT_COLUMNS = 'id, item_id, brand_id, pack_uom_id, conversion_factor, active, created_at, updated_at';
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

type PackVariantRow = Omit<PackVariant, 'created_at' | 'updated_at'> & { created_at: Date; updated_at: Date };
type PackVariantViewRow = Omit<PackVariantView, 'created_at' | 'updated_at'> & { created_at: Date; updated_at: Date };

/** Display fields (ADR-0021 D-01.2): item, base unit, brand and pack unit names with their active flags. */
const VIEW_SELECT = `SELECT pv.id, pv.item_id, pv.brand_id, pv.pack_uom_id, pv.conversion_factor, pv.active, pv.created_at, pv.updated_at,
         im.item_code, im.item_name, bu.name AS base_uom, im.active AS item_active,
         b.name AS brand_name, b.active AS brand_active, pu.name AS pack_uom_name, pu.active AS pack_uom_active
  FROM pack_variant pv
  JOIN item_master im ON im.id = pv.item_id
  JOIN uom_master bu ON bu.id = im.base_uom_id
  JOIN brand_master b ON b.id = pv.brand_id
  JOIN uom_master pu ON pu.id = pv.pack_uom_id`;

function toView({ created_at, updated_at, ...row }: PackVariantViewRow): PackVariantView {
  return { ...row, created_at: created_at.toISOString(), updated_at: updated_at.toISOString() };
}

function toPackVariant(row: PackVariantRow): PackVariant {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

export class PgPackVariantRepository implements PackVariantRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: PackVariantInput, auth: AuthContext): Promise<PackVariantView | null> {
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
        return this.view(client, packVariant.id);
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

  async update(id: string, input: PackVariantPatch, auth: AuthContext): Promise<PackVariantView | null> {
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
        return this.view(client, after.id);
      });
    } catch (error) {
      if (hasCode(error, UNIQUE_VIOLATION)) {
        throw new AppError(409, 'DUPLICATE_PACK_VARIANT', 'This exact item/brand/pack UOM/conversion combination already exists');
      }
      throw error;
    }
  }

  async list(auth: AuthContext, filter: PackVariantListFilter = {}): Promise<PackVariantView[]> {
    // Pack Variant carries no branch_id of its own; scope the read the same
    // way create/update do, via the referenced item's branch, so no cross-
    // branch pack variant can be listed. Paging is keyset on (created_at, id)
    // after the row `after_id` of the caller's branch (an unknown id or one of
    // another branch gives an empty page).
    const result = await readerFor(this.pool).query<PackVariantViewRow>(
      `${VIEW_SELECT}
       WHERE im.branch_id = $1
         AND ($2::uuid IS NULL OR pv.item_id = $2) AND ($3::uuid IS NULL OR pv.brand_id = $3)
         AND ($4::boolean IS NULL OR pv.active = $4)
         AND ($5::text IS NULL OR im.item_name ILIKE $5 OR im.item_code ILIKE $5 OR b.name ILIKE $5 OR pu.name ILIKE $5)
         AND ($6::uuid IS NULL OR (pv.created_at, pv.id) > (
           SELECT a.created_at, a.id FROM pack_variant a JOIN item_master ai ON ai.id = a.item_id
           WHERE a.id = $6 AND ai.branch_id = $1))
       ORDER BY pv.created_at, pv.id
       LIMIT $7`,
      [
        auth.branchId, filter.item_id ?? null, filter.brand_id ?? null, filter.active ?? null,
        filter.search ? likePattern(filter.search) : null, filter.after_id ?? null, filter.max_rows ?? null,
      ],
    );
    return result.rows.map(toView);
  }

  private async view(client: Pick<PoolClient, 'query'>, id: string): Promise<PackVariantView> {
    const result = await client.query<PackVariantViewRow>(`${VIEW_SELECT} WHERE pv.id = $1`, [id]);
    const row = result.rows[0];
    if (!row) throw new Error('Saved pack variant could not be read back');
    return toView(row);
  }
}
