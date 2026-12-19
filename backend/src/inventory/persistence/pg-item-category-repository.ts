import type { Pool } from 'pg';
import { ITEM_CATEGORY_ERRORS, type ItemCategory } from '../domain/item-category.js';
import { PgBranchNamedList } from './pg-branch-named-list.js';

/** Item categories (Mahir 4.1, contract 5.1) on PostgreSQL: the branch named list of item_category. */
export const pgItemCategoryRepository = (pool: Pool) => new PgBranchNamedList<ItemCategory>(pool, {
  table: 'item_category', audit: 'item_category_audit', auditKey: 'category_id', countColumn: 'item_count',
  count: 'SELECT count(*) FROM item_master im WHERE im.category_id = c.id AND im.branch_id = c.branch_id',
  errors: ITEM_CATEGORY_ERRORS,
});
