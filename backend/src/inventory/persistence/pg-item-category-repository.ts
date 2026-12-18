import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { isUniqueViolation } from '../../platform/pg-errors.js';
import type { ItemCategoryRepository } from '../application/item-category-repository.js';
import type { ItemCategory, ItemCategoryInput, ItemCategoryListQuery, ItemCategoryPatch } from '../domain/item-category.js';
import { likePattern } from '../domain/paging.js';
import { readerFor, withTransaction } from './transaction.js';

type CategoryRow = Omit<ItemCategory, 'created_at' | 'updated_at'> & { created_at: Date; updated_at: Date };

const CATEGORY_COLUMNS = `c.id, c.name, c.active, c.created_at, c.updated_at,
  (SELECT count(*) FROM item_master im WHERE im.category_id = c.id AND im.branch_id = c.branch_id)::int AS item_count`;

function toCategory(row: CategoryRow): ItemCategory {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

/** Same audit pattern as the brand master (CREATE / UPDATE, before / after), with the branch (ADR-0026). */
async function appendCategoryAudit(
  client: PoolClient, auth: AuthContext, action: 'CREATE' | 'UPDATE', before: ItemCategory | null, after: ItemCategory,
): Promise<void> {
  await client.query(
    `INSERT INTO item_category_audit (id, category_id, branch_id, actor_id, actor_role, action, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [randomUUID(), after.id, auth.branchId, auth.userId, auth.role, action,
      before === null ? null : JSON.stringify(before), JSON.stringify(after)],
  );
}

export class PgItemCategoryRepository implements ItemCategoryRepository {
  constructor(private readonly pool: Pool) {}

  /** The id of the branch's category with this name (any case), for 409 DUPLICATE_ITEM_CATEGORY_NAME. */
  private async duplicate(name: string, auth: AuthContext, exceptId: string | null): Promise<AppError> {
    const found = await readerFor(this.pool).query<{ id: string }>(
      'SELECT id FROM item_category WHERE branch_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)',
      [auth.branchId, name, exceptId],
    );
    return new AppError(409, 'DUPLICATE_ITEM_CATEGORY_NAME', 'A category with this name already exists',
      found.rows[0] ? { existing_id: found.rows[0].id } : {});
  }

  async create(input: ItemCategoryInput, auth: AuthContext): Promise<ItemCategory> {
    try {
      return await withTransaction(this.pool, async (client) => {
        const taken = await client.query<{ id: string }>(
          'SELECT id FROM item_category WHERE branch_id = $1 AND lower(name) = lower($2)', [auth.branchId, input.name],
        );
        if (taken.rows[0]) {
          throw new AppError(409, 'DUPLICATE_ITEM_CATEGORY_NAME', 'A category with this name already exists', { existing_id: taken.rows[0].id });
        }
        const id = randomUUID();
        await client.query('INSERT INTO item_category (id, branch_id, name) VALUES ($1, $2, $3)', [id, auth.branchId, input.name]);
        const created = await client.query<CategoryRow>(`SELECT ${CATEGORY_COLUMNS} FROM item_category c WHERE c.id = $1`, [id]);
        const category = toCategory(created.rows[0]!);
        await appendCategoryAudit(client, auth, 'CREATE', null, category);
        return category;
      });
    } catch (error) {
      // A concurrent insert of the same name (unique index race): the same answer as the check above.
      if (isUniqueViolation(error)) throw await this.duplicate(input.name, auth, null);
      throw error;
    }
  }

  async update(id: string, patch: ItemCategoryPatch, auth: AuthContext): Promise<ItemCategory | null> {
    try {
      return await withTransaction(this.pool, async (client) => {
        const existing = await client.query<CategoryRow>(
          `SELECT ${CATEGORY_COLUMNS} FROM item_category c WHERE c.id = $1 AND c.branch_id = $2 FOR UPDATE OF c`, [id, auth.branchId],
        );
        const row = existing.rows[0];
        if (!row) return null;
        const before = toCategory(row);
        const name = patch.name ?? before.name;
        const active = patch.active ?? before.active;
        // The same values: nothing is written (no audit row, no new updated_at).
        if (name === before.name && active === before.active) return before;
        if (name.toLowerCase() !== before.name.toLowerCase()) {
          const taken = await client.query<{ id: string }>(
            'SELECT id FROM item_category WHERE branch_id = $1 AND lower(name) = lower($2) AND id <> $3', [auth.branchId, name, id],
          );
          if (taken.rows[0]) {
            throw new AppError(409, 'DUPLICATE_ITEM_CATEGORY_NAME', 'A category with this name already exists', { existing_id: taken.rows[0].id });
          }
        }
        await client.query(
          'UPDATE item_category SET name = $3, active = $4, updated_at = clock_timestamp() WHERE id = $1 AND branch_id = $2',
          [id, auth.branchId, name, active],
        );
        const updated = await client.query<CategoryRow>(`SELECT ${CATEGORY_COLUMNS} FROM item_category c WHERE c.id = $1`, [id]);
        const after = toCategory(updated.rows[0]!);
        await appendCategoryAudit(client, auth, 'UPDATE', before, after);
        return after;
      });
    } catch (error) {
      if (isUniqueViolation(error) && patch.name !== undefined) throw await this.duplicate(patch.name, auth, id);
      throw error;
    }
  }

  async list(query: ItemCategoryListQuery, auth: AuthContext): Promise<ItemCategory[]> {
    const result = await readerFor(this.pool).query<CategoryRow>(
      `SELECT ${CATEGORY_COLUMNS} FROM item_category c
       WHERE c.branch_id = $1 AND ($2::boolean IS NULL OR c.active = $2)
         AND ($3::text IS NULL OR c.name ILIKE $3 ESCAPE '\\')
       ORDER BY lower(c.name), c.id`,
      [auth.branchId, query.active ?? null, query.search === undefined ? null : likePattern(query.search)],
    );
    return result.rows.map(toCategory);
  }
}
