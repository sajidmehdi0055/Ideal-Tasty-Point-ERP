import { MENU_EXPORT_COLUMNS } from '../../pos/domain/menu-export.js';
import type { MenuImportAddon, MenuImportSize, MenuImportVariant } from '../../pos/domain/menu-import.js';
import type { ColumnDefinition } from './csv.js';

/** ADR-0017 D-01: one file per kind, imported in this order. */
export const IMPORT_KINDS = ['units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants', 'opening_stock',
  'menu_recipes', 'batch_recipes', 'menu_sizes', 'menu_prices'] as const;
export type ImportKind = typeof IMPORT_KINDS[number];
/** Mahir 5.2 (mahir-5.2-recipe-tools-contract.md 3.3): one CSV row = one recipe line; rows are grouped by their target. */
export type RecipeImportKind = Extract<ImportKind, 'menu_recipes' | 'batch_recipes'>;
export const isRecipeImportKind = (kind: ImportKind): kind is RecipeImportKind => kind === 'menu_recipes' || kind === 'batch_recipes';
/** Mahir 3.7 (mahir-3.7-menu-export-import-contract.md I-1): updates of existing menu sizes / prices, never new records. */
export type MenuImportKind = Extract<ImportKind, 'menu_sizes' | 'menu_prices'>;
export const isMenuImportKind = (kind: ImportKind): kind is MenuImportKind => kind === 'menu_sizes' || kind === 'menu_prices';

/**
 * 3.7: the menu export's own columns, so an exported file reads back as is: menu_sizes = the items part (code + size
 * required), menu_prices = the items and addons parts (a row is a size by code + size or an add-on by group + addon).
 */
const optionalColumns = (names: readonly string[]) => names.map(name => ({ name, required: false }));
const MENU_SIZE_COLUMNS: readonly ColumnDefinition[] = MENU_EXPORT_COLUMNS.items
  .map(name => ({ name, required: name === 'code' || name === 'size' }));
const MENU_PRICE_COLUMNS: readonly ColumnDefinition[] = [
  ...optionalColumns(MENU_EXPORT_COLUMNS.items).map(column => (column.name === 'price' ? { ...column, required: true } : column)),
  ...optionalColumns(MENU_EXPORT_COLUMNS.addons.filter(name => name !== 'price')),
];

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
  // 5.2: the target columns, output and the header values are checked per recipe (evaluate-recipes.ts), not per row.
  menu_recipes: [
    { name: 'menu_item', required: false }, { name: 'size', required: false }, { name: 'addon_group', required: false },
    { name: 'addon', required: false }, { name: 'group', required: false }, { name: 'stock_item', required: true },
    { name: 'quantity', required: true }, { name: 'unit', required: false }, { name: 'order_types', required: false },
  ],
  batch_recipes: [
    { name: 'wip_item', required: true }, { name: 'output_quantity', required: false }, { name: 'extra_cost', required: false },
    { name: 'instructions', required: false }, { name: 'group', required: false }, { name: 'stock_item', required: true },
    { name: 'quantity', required: true }, { name: 'unit', required: false }, { name: 'waste_pct', required: false },
  ],
  menu_sizes: MENU_SIZE_COLUMNS,
  menu_prices: MENU_PRICE_COLUMNS,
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
  /** 5.2: menu sizes and add-ons through POS's read contract pos_menu_recipe_target (deal sizes are not in it). */
  recipeTargets?: { target_kind: 'SIZE' | 'ADDON'; target_id: string; menu_item_id: string | null; item_code: string | null; item_name: string;
    size_name: string; active: boolean }[];
  /** 5.2: the branch's stock items with type and base unit name. */
  recipeItems?: { id: string; item_code: string; item_name: string; primary_item_type: string; base_uom: string; active: boolean }[];
  /** 5.2: the packs of the branch's stock items with their pack unit name. */
  recipePacks?: { id: string; item_id: string; pack_unit: string; conversion_factor: string; active: boolean }[];
  /** 5.2: targets whose recipe has a version in force or waiting (sizes / add-ons by target id, batch recipes by WIP item id). */
  recipeHeads?: { target_id: string; active_no: number | null; pending_no: number | null }[];
  /** 5.2: the branch's recipe groups. */
  recipeGroups?: { id: string; name: string; active: boolean }[];
  /** 3.7: the branch's menu sizes, add-ons and variants (POS-owned SQL, pos/persistence/menu-export-store.ts). */
  menuSizes?: MenuImportSize[];
  menuAddons?: MenuImportAddon[];
  menuVariants?: MenuImportVariant[];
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
  menu_recipes: ['recipeTargets', 'recipeItems', 'recipePacks', 'recipeHeads', 'recipeGroups'],
  batch_recipes: ['recipeItems', 'recipePacks', 'recipeHeads', 'recipeGroups'],
  menu_sizes: ['menuSizes', 'menuVariants'],
  menu_prices: ['menuSizes', 'menuAddons'],
};
