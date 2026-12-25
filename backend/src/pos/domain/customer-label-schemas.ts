import { z } from 'zod';
import { cursorParam, limitParam, PAGE_DEFAULT_LIMIT } from '../../inventory/domain/paging.js';
import { boolParam } from '../../platform/validation/schemas.js';
import { moneyZeroCapped } from './pay-schemas.js';
import { idSchema, nameText } from './schemas.js';

/** Request schemas of customer groups and levels (Mahir parity 9.4, docs/engineering/mahir-9.4-groups-levels-contract.md 4, 6). */
export const LEVEL_COLOURS = ['AMBER', 'GREY', 'BLUE', 'GREEN'] as const;
/** At most this many active levels in a branch (contract 6). */
export const MAX_ACTIVE_LEVELS = 10;
/** L-3: 0 = this condition is not used. */
export const LEVEL_NEEDS_CONDITION = 'min_spend or min_orders must be more than 0';

const days = z.number().int().min(1).max(365);
const levelFields = {
  name: nameText(40),
  colour: z.enum(LEVEL_COLOURS),
  rank: z.number().int().min(1).max(99),
  min_spend: moneyZeroCapped('Spend limit'),
  min_orders: z.number().int().min(0).max(99_999),
  window_days: days,
  hold_days: days,
};

export const levelCreateSchema = z.object(levelFields).strict()
  .refine(value => value.min_spend !== '0.00' || value.min_orders > 0, { message: LEVEL_NEEDS_CONDITION, path: ['min_spend'] });
export type LevelCreateInput = z.infer<typeof levelCreateSchema>;

export const levelPatchSchema = z.object({ ...levelFields, active: z.boolean() }).partial().strict()
  .refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required');
export type LevelPatchInput = z.infer<typeof levelPatchSchema>;

export const levelsQuerySchema = z.object({
  active: boolParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  /** Keyset: rank (highest first), lower(name), id. */
  cursor: cursorParam(z.tuple([z.number().int().min(1).max(99), z.string().max(400), z.uuid()])).optional(),
}).strict();
export type LevelsQuery = z.infer<typeof levelsQuerySchema>;

/** One group (or none) for 1 to 200 customers; an id given twice counts once. */
export const customerGroupSchema = z.object({
  customer_ids: z.array(idSchema).min(1).max(200).transform(ids => [...new Set(ids)]),
  group_id: idSchema.nullable(),
}).strict();
export type CustomerGroupInput = z.infer<typeof customerGroupSchema>;
