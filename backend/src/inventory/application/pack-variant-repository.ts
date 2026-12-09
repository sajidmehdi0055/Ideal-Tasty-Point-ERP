import type { AuthContext } from '../../auth/context.js';
import type { PackVariantInput, PackVariantListFilter, PackVariantPatch, PackVariantView } from '../domain/pack-variant.js';

export interface PackVariantRepository {
  /**
   * Returns null when item_id does not exist in auth's branch (surfaced as 404, not 400/403).
   * 400 INVALID_REFERENCE for an unknown brand or pack unit; 409 ITEM_INACTIVE /
   * BRAND_INACTIVE / UOM_INACTIVE (ADR-0016 D-02).
   */
  create(input: PackVariantInput, auth: AuthContext): Promise<PackVariantView | null>;
  /** Returns null when the pack variant, or its item's branch, does not match auth. */
  update(id: string, input: PackVariantPatch, auth: AuthContext): Promise<PackVariantView | null>;
  /**
   * Scoped to pack variants whose item belongs to auth.branchId; never returns
   * another branch's data. Ordered by created_at, id; optional filters, and
   * `after_id` / `max_rows` for paging (the service builds the page).
   */
  list(auth: AuthContext, filter?: PackVariantListFilter): Promise<PackVariantView[]>;
}
