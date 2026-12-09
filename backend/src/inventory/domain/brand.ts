import { z } from 'zod';
import { AppError } from '../../errors.js';

const requiredText = z.string().trim().min(1).refine(value => !value.includes('\u0000'), 'NUL characters are invalid');
export const brandInputSchema = z.object({
  name: requiredText,
}).strict();

export const brandPatchSchema = z.object({
  name: requiredText.optional(),
  active: z.boolean().optional(),
}).strict().refine(
  value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required',
);
export const brandIdSchema = z.uuid();
export type BrandInput = z.infer<typeof brandInputSchema>;
export type BrandPatch = z.infer<typeof brandPatchSchema>;
/**
 * ADR-0016 D-01: a brand's name is fixed once created (reports depend on it).
 * Sending the stored name again is not a change. A misspelt brand is replaced
 * by a new brand and the wrong one deactivated.
 */
export function assertBrandNameUnchanged(storedName: string, patch: BrandPatch): void {
  if (patch.name !== undefined && patch.name !== storedName) {
    throw new AppError(409, 'BRAND_NAME_LOCKED', 'A brand name cannot be changed; create a new brand and deactivate this one');
  }
}

export interface Brand extends BrandInput {
  id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}
