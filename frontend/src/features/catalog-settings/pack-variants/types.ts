/**
 * Mirrors backend/src/inventory/domain/pack-variant.ts and backend/README.md
 * "Pack Variant" (S-02, ADR-0007 D-04): conversion_factor is a decimal string,
 * "1 of this pack = conversion_factor × the item's Base UOM".
 */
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

/** ADR-0021: every pack variant answer (list, create, edit) names its item, brand and units. */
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

export interface PackVariantInput {
  item_id: string;
  brand_id: string;
  pack_uom_id: string;
  conversion_factor: string;
}

/** item, brand and pack UOM are fixed after creation; only these change. */
export interface PackVariantPatch {
  conversion_factor?: string;
  active?: boolean;
}

/** Same rule as the backend schema: up to 12 whole digits, up to 6 decimals, plain digits only. */
export const CONVERSION_FACTOR_PATTERN = /^\d{1,12}(\.\d{1,6})?$/;
