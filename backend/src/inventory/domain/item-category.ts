import { z } from 'zod';
import { boolParam, requiredTextMax } from '../../platform/validation/schemas.js';
import { searchParam } from './paging.js';

/**
 * Item categories (Mahir parity slice 4.1, contract D-12, 5.1): a branch list with a unique name per branch
 * (case-insensitive), switched on / off, never deleted. Same shape and guards as the brand master, plus branch.
 */
const categoryName = requiredTextMax(60).refine(value => !/[\p{Cc}]/u.test(value), 'Control characters are invalid');

export const itemCategoryInputSchema = z.object({ name: categoryName }).strict();

export const itemCategoryPatchSchema = z.object({
  name: categoryName.optional(),
  active: z.boolean().optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required');

export const itemCategoryIdSchema = z.uuid();

export const itemCategoryListQuerySchema = z.object({
  active: boolParam.optional(),
  search: searchParam.optional(),
}).strict();

export type ItemCategoryInput = z.infer<typeof itemCategoryInputSchema>;
export type ItemCategoryPatch = z.infer<typeof itemCategoryPatchSchema>;
export type ItemCategoryListQuery = z.infer<typeof itemCategoryListQuerySchema>;

export interface ItemCategory {
  id: string;
  name: string;
  active: boolean;
  /** Items of the branch in this category (active or not). */
  item_count: number;
  created_at: string;
  updated_at: string;
}
