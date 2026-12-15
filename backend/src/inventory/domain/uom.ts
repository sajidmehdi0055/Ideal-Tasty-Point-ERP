import { z } from 'zod';
import { requiredText } from '../../platform/validation/schemas.js';

export const UOM_UNIT_TYPES = ['WEIGHT', 'VOLUME', 'COUNT', 'PACKAGING'] as const;

export const uomInputSchema = z.object({
  name: requiredText,
  unit_type: z.enum(UOM_UNIT_TYPES),
}).strict();

export const uomPatchSchema = z.object({
  name: requiredText.optional(),
  unit_type: z.enum(UOM_UNIT_TYPES).optional(),
  active: z.boolean().optional(),
}).strict().refine(
  value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required',
);
export const uomIdSchema = z.uuid();
export type UomInput = z.infer<typeof uomInputSchema>;
export type UomPatch = z.infer<typeof uomPatchSchema>;
export interface Uom extends UomInput {
  id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}
