/** Mirrors backend/src/inventory/domain/brand.ts and backend/README.md "Brand Master" (S-02). */
export interface BrandInput {
  name: string;
}

export interface Brand extends BrandInput {
  id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface BrandPatch {
  name?: string;
  active?: boolean;
}

/** The non-branded sentinel seeded by the S-02 migration (ADR-0003). */
export const GENERIC_BRAND_NAME = 'Generic / No Brand';
