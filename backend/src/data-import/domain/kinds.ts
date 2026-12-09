import type { ColumnDefinition } from './csv.js';

/** ADR-0017 D-01: one file per kind, imported in this order. */
export const IMPORT_KINDS = ['units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants', 'opening_stock'] as const;
export type ImportKind = typeof IMPORT_KINDS[number];

/**
 * Template columns per kind (backend/import-templates/<kind>.csv). Taken from
 * the create schemas of the screens; references to other records are names or
 * codes, never database ids.
 */
export const KIND_COLUMNS: Readonly<Record<ImportKind, readonly ColumnDefinition[]>> = {
  units: [{ name: 'name', required: true }, { name: 'unit_type', required: true }],
  brands: [{ name: 'name', required: true }],
  suppliers: [{ name: 'name', required: true }, { name: 'contact', required: false }, { name: 'type', required: true }],
  locations: [{ name: 'name', required: true }, { name: 'location_type', required: true }, { name: 'parent', required: false }],
  items: [
    { name: 'item_name', required: true }, { name: 'primary_item_type', required: true },
    { name: 'base_uom', required: true }, { name: 'brand', required: true },
  ],
  pack_variants: [
    { name: 'item', required: true }, { name: 'brand', required: true },
    { name: 'pack_unit', required: true }, { name: 'conversion_factor', required: true },
  ],
  opening_stock: [{ name: 'item', required: true }, { name: 'location', required: true }, { name: 'quantity', required: true }],
};

/** Database state an import of one kind depends on (the caller's branch where records are branch-owned). */
export interface ImportSnapshot {
  units?: { id: string; name: string; unit_type: string; active: boolean }[];
  brands?: { id: string; name: string; active: boolean }[];
  suppliers?: { id: string; name: string; active: boolean }[];
  locations?: { id: string; name: string; location_type: string; parent_id: string | null; active: boolean }[];
  items?: { id: string; item_code: string; item_name: string; active: boolean }[];
  packVariants?: { id: string; item_id: string; brand_id: string; pack_uom_id: string; conversion_factor: string }[];
  /** Item + location pairs with any stock movement, and whether one of them is the opening entry. */
  stockPairs?: { item_id: string; location_id: string; has_opening: boolean }[];
}

/** Which parts of the snapshot each kind reads (and its checksum covers). */
export const SNAPSHOT_PARTS: Readonly<Record<ImportKind, readonly (keyof ImportSnapshot)[]>> = {
  units: ['units'],
  brands: ['brands'],
  suppliers: ['suppliers'],
  locations: ['locations'],
  items: ['items', 'units'],
  pack_variants: ['items', 'brands', 'units', 'packVariants'],
  opening_stock: ['items', 'locations', 'stockPairs'],
};
