import { z } from 'zod';
import { cursorParam, limitParam, searchParam } from './paging.js';

// Transported as a decimal string end-to-end (never a JSON number) so the
// NUMERIC(18,6) "never float" guarantee holds at the API boundary too, not
// only at rest in PostgreSQL.
const conversionFactorSchema = z.string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/, 'conversion_factor must be a plain decimal string, e.g. "16" or "16.5"')
  .refine(value => Number(value) > 0, 'conversion_factor must be greater than 0');

export const packVariantInputSchema = z.object({
  item_id: z.uuid(),
  brand_id: z.uuid(),
  pack_uom_id: z.uuid(),
  conversion_factor: conversionFactorSchema,
}).strict();

export const packVariantPatchSchema = z.object({
  conversion_factor: conversionFactorSchema.optional(),
  active: z.boolean().optional(),
}).strict().refine(
  value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required',
);
export const packVariantIdSchema = z.uuid();
export type PackVariantInput = z.infer<typeof packVariantInputSchema>;
export type PackVariantPatch = z.infer<typeof packVariantPatchSchema>;
export interface PackVariant {
  id: string;
  item_id: string;
  brand_id: string;
  pack_uom_id: string;
  conversion_factor: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * GET /api/inventory/pack-variants (ADR-0021, audit slice A4). Optional
 * filters and paging (limit / cursor -> X-Next-Cursor); without limit and
 * cursor every matching pack variant is returned, as before (the purchase,
 * PO and receiving forms read the whole catalogue). Order: created_at, id.
 */
export const packVariantListQuerySchema = z.object({
  item_id: z.uuid().optional(),
  brand_id: z.uuid().optional(),
  active: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
  /** Item name or code, brand name or pack unit name (case-insensitive substring). */
  search: searchParam.optional(),
  limit: limitParam.optional(),
  /** Cursor = the id of the last row of the previous page. */
  cursor: cursorParam(z.tuple([z.uuid()])).optional(),
}).strict();
export type PackVariantListQuery = z.infer<typeof packVariantListQuerySchema>;

/** What the repository reads: rows after `after_id` (in list order), at most `max_rows`. */
export interface PackVariantListFilter {
  item_id?: string | undefined;
  brand_id?: string | undefined;
  active?: boolean | undefined;
  search?: string | undefined;
  after_id?: string | undefined;
  max_rows?: number | undefined;
}

/** Every pack variant response (list, create, edit) carries the names the screens show (ADR-0021 D-01.2). */
export interface PackVariantView extends PackVariant {
  item_code: string;
  item_name: string;
  base_uom: string;
  item_active: boolean;
  brand_name: string;
  brand_active: boolean;
  pack_uom_name: string;
  pack_uom_active: boolean;
}
