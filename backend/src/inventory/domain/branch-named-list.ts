import { z } from 'zod';
import { boolParam, requiredTextMax } from '../../platform/validation/schemas.js';
import { searchParam } from './paging.js';

/**
 * A branch named list (Mahir parity 4.1 item categories, 5.2 recipe groups; mahir-5.2-recipe-tools-contract.md 3.1):
 * a name unique per branch (case-insensitive), switched on / off, never deleted. One set of schemas, one service and
 * one repository serve every list; each list is a configuration (table, audit table, count, permissions, error codes).
 */
const listName = requiredTextMax(60).refine(value => !/[\p{Cc}]/u.test(value), 'Control characters are invalid');

export const namedListInputSchema = z.object({ name: listName }).strict();

export const namedListPatchSchema = z.object({
  name: listName.optional(),
  active: z.boolean().optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required');

export const namedListIdSchema = z.uuid();

export const namedListQuerySchema = z.object({
  active: boolParam.optional(),
  search: searchParam.optional(),
}).strict();

export type NamedListInput = z.infer<typeof namedListInputSchema>;
export type NamedListPatch = z.infer<typeof namedListPatchSchema>;
export type NamedListQuery = z.infer<typeof namedListQuerySchema>;

/** One entry of a list; `Count` names its usage count (`item_count`, `recipe_count`). */
export type NamedListEntry<Count extends string> = {
  id: string;
  name: string;
  active: boolean;
  created_at: string;
  updated_at: string;
} & { [K in Count]: number };

/** What a list answers when a name is taken (409, with the existing entry's id when known) or an id is not found (404). */
export interface NamedListErrors {
  duplicate: (existingId: string | undefined) => Error;
  notFound: () => Error;
}
