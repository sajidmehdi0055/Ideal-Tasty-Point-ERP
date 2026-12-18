import { json, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import type { Item } from '../../items/types';
import type { PackVariantView } from '../../catalog-settings/pack-variants/types';
import type { BatchItem, BatchRow } from '../../stock/batches/types';
import type {
  RecipeChangeRow,
  RecipeDetail,
  RecipeGroup,
  RecipeLine,
  RecipeListRow,
  RecipeReview,
  RecipeSummary,
  RecipeTarget,
  RecipeVersion,
  RecipeVersionSummary,
  SoldWithoutRecipe,
  SoldWithoutRecipeRow,
} from '../types';
import type { RecipeRate } from '../api';

/**
 * Typed fixtures of every RCP-1 / PRD-0 route (docs/engineering/rcp-1-prd-0-contract.md
 * 8.3, 8.4, 8.8; 14 "Stubs until the backend is merged"). Shapes are the
 * contract's 8.2 types, so a shape change breaks the typecheck here first.
 */
export const T0 = '2026-12-04T07:00:00.000Z';
export const T1 = '2026-12-13T05:00:00.000Z';

export const TARGET_LARGE: RecipeTarget = {
  kind: 'SIZE', id: 'size-tikka-l', item_id: 'mi-tikka', item_name: 'Tikka Pizza', item_name_ur: 'ٹکا پیزا', name: 'Large', name_ur: null,
  category_name: 'Pizza', department_id: 'd1', department_name: 'Pizza', active: true,
};
export const TARGET_MEDIUM: RecipeTarget = { ...TARGET_LARGE, id: 'size-tikka-m', name: 'Medium' };
export const TARGET_SMALL: RecipeTarget = { ...TARGET_LARGE, id: 'size-tikka-s', name: 'Small' };
export const TARGET_CHEESE: RecipeTarget = {
  kind: 'ADDON', id: 'addon-cheese', item_id: null, item_name: 'Extras', item_name_ur: null, name: 'Extra cheese', name_ur: null,
  category_name: null, department_id: null, department_name: null, active: true,
};

export const PEOPLE = {
  owner: { id: 'user-owner', name: 'Imran Ahmed', role: 'OWNER' },
  manager: { id: 'user-manager', name: 'Bilal Khan', role: 'MANAGER' },
  kashif: { id: 'user-kashif', name: 'Kashif', role: 'MANAGER' },
};

export function line(overrides: Partial<RecipeLine> = {}): RecipeLine {
  return {
    line_no: 1, item_id: 'item-dough', item_code: 'WIP-001', item_name: 'Dough ball', item_type: 'WIP_SEMI_FINISHED', base_uom: 'PCS',
    pack_variant_id: null, pack_label: null, quantity: '1.000000', conversion_factor: '1.000000', quantity_base: '1.000000', order_types: null,
    waste_pct: null, quantity_stock_base: overrides.quantity_base ?? '1.000000',
    ...overrides,
  };
}

export const DOUGH = line();
export const CHEESE_015 = line({
  line_no: 2, item_id: 'item-cheese', item_code: 'RM-010', item_name: 'Mozzarella cheese', item_type: 'RAW_MATERIAL', base_uom: 'KG',
  quantity: '0.150000', quantity_base: '0.150000',
});
export const CHEESE_018 = { ...CHEESE_015, quantity: '0.180000', quantity_base: '0.180000', quantity_stock_base: '0.180000' };
export const BOX_LINE = line({
  line_no: 3, item_id: 'item-box', item_code: 'PK-002', item_name: 'Pizza box', item_type: 'DIRECT_PURCHASE_SALE', base_uom: 'PCS',
  pack_variant_id: 'pv-box10', pack_label: 'BOX of 10 pcs', quantity: '0.100000', conversion_factor: '10.000000', quantity_base: '1.000000',
});

/** With purchase.view the lines carry their cost (5.5). */
export function withCost(value: RecipeLine, rate: string | null, lineCost: string | null): RecipeLine {
  return { ...value, cost: { rate_per_base: rate, rate_date: rate ? '2026-12-03' : null, line_cost: lineCost, rate_source: rate ? 'PURCHASE' : null } };
}

export function version(overrides: Partial<RecipeVersion> = {}): RecipeVersion {
  return {
    id: 'v3', recipe_id: 'r-large', version_no: 3, status: 'ACTIVE', base_version_id: 'v2', base_version_no: 2, change_note: 'Less sauce',
    proposed_by: PEOPLE.owner, proposed_at: T0, needs_approval: false, decided_by: null, decided_at: null, decision_note: null,
    effective_from: T0, effective_to: null, uses_no_stock: false, lines: [DOUGH, CHEESE_015], batch: null, ...overrides,
  };
}

export const V3 = version();
export const V4_PENDING = version({
  id: 'v4', version_no: 4, status: 'PENDING', base_version_id: 'v3', base_version_no: 3, change_note: '<b>More cheese</b> — زیادہ پنیر',
  proposed_by: PEOPLE.kashif, proposed_at: T1, needs_approval: true, effective_from: null, lines: [DOUGH, { ...CHEESE_018 }, BOX_LINE],
});

export function detail(overrides: Partial<RecipeDetail> = {}): RecipeDetail {
  return {
    target: TARGET_LARGE, recipe_id: 'r-large', active: V3, waiting: null, save_mode: 'DIRECT', can_decide: false, can_withdraw: false,
    server_time: T1, group: null, ...overrides,
  };
}

export const EMPTY_DETAIL: RecipeDetail = detail({ target: TARGET_SMALL, recipe_id: null, active: null });

export function listRow(target: RecipeTarget, overrides: Partial<RecipeListRow> = {}): RecipeListRow {
  return {
    target, recipe_id: `r-${target.id}`, active_version: { id: `v-${target.id}`, version_no: 3, line_count: 2, effective_from: T0, uses_no_stock: false, output_quantity: null },
    waiting_change: null, has_inactive_item: false, group: null, ...overrides,
  };
}

export const ROW_LARGE = listRow(TARGET_LARGE, { waiting_change: { id: 'v4', version_no: 4, proposed_by_name: 'Kashif', proposed_at: T1 } });
export const ROW_MEDIUM = listRow(TARGET_MEDIUM);
export const ROW_SMALL_MISSING = listRow(TARGET_SMALL, { recipe_id: null, active_version: null });
export const ROW_CHEESE = listRow(TARGET_CHEESE, { active_version: { id: 'v-ch', version_no: 1, line_count: 1, effective_from: T0, uses_no_stock: false, output_quantity: null } });

export const SUMMARY: RecipeSummary = { sizes: { total_active: 600, missing: 212, waiting: 3 }, addons: { total_active: 40, with_recipe: 12, waiting: 1 },
  batches: { total_active: 8, with_recipe: 5, waiting: 0 } };

export const REVIEW_V4: RecipeReview = {
  target: TARGET_LARGE,
  version: V4_PENDING,
  base: V3,
  in_force: V3,
  diff: [
    { item_id: 'item-dough', item_name: 'Dough ball', base_uom: 'PCS', before_base: '1.000000', after_base: '1.000000', before_label: '1 pcs', after_label: '1 pcs', before_waste_pct: null, after_waste_pct: null },
    { item_id: 'item-cheese', item_name: 'Mozzarella cheese', base_uom: 'KG', before_base: '0.150000', after_base: '0.180000', before_label: '0.15 kg', after_label: '0.18 kg', before_waste_pct: null, after_waste_pct: null },
    { item_id: 'item-box', item_name: 'Pizza box', base_uom: 'PCS', before_base: null, after_base: '1.000000', before_label: null, after_label: '0.1 BOX of 10 pcs', before_waste_pct: null, after_waste_pct: null },
  ],
  can_decide: true,
  can_withdraw: false,
  server_time: T1,
};

export function summaryOf(value: RecipeVersion): RecipeVersionSummary {
  return {
    id: value.id, version_no: value.version_no, status: value.status, line_count: value.lines.length, change_note: value.change_note,
    proposed_by_name: value.proposed_by.name, proposed_role: value.proposed_by.role, proposed_at: value.proposed_at,
    decided_by_name: value.decided_by?.name ?? null, decided_at: value.decided_at, effective_from: value.effective_from, effective_to: value.effective_to,
  };
}

export const CHANGE_V4: RecipeChangeRow = {
  version_id: 'v4', target: TARGET_LARGE, version_no: 4, base_version_no: 3, change_note: V4_PENDING.change_note, proposed_by_name: 'Kashif',
  proposed_role: 'MANAGER', proposed_at: T1, lines_added: 1, lines_removed: 0, lines_changed: 1, status: 'PENDING',
  decided_by_name: null, decision_note: null, header_changed: false,
};

export const RATES: RecipeRate[] = [
  { item_id: 'item-cheese', rate_per_base: '1450.00', rate_date: '2026-12-03' },
  { item_id: 'item-dough', rate_per_base: null, rate_date: null },
  { item_id: 'item-box', rate_per_base: '25.00', rate_date: '2026-12-01' },
];

export function stockItem(id: string, code: string, name: string, type: Item['primary_item_type'], uom: string): Item {
  return { id, item_code: code, item_name: name, primary_item_type: type, base_uom: uom, brand: 'Generic / No Brand', branch_id: 'branch-main', active: true, created_at: T0, updated_at: T0 };
}

export const ITEMS: Item[] = [
  stockItem('item-dough', 'WIP-001', 'Dough ball', 'WIP_SEMI_FINISHED', 'PCS'),
  stockItem('item-cheese', 'RM-010', 'Mozzarella cheese', 'RAW_MATERIAL', 'KG'),
  stockItem('item-box', 'PK-002', 'Pizza box', 'DIRECT_PURCHASE_SALE', 'PCS'),
  stockItem('item-sauce', 'WIP-002', 'Pizza sauce', 'WIP_SEMI_FINISHED', 'KG'),
];

export const PACK_BOX10: PackVariantView = {
  id: 'pv-box10', item_id: 'item-box', brand_id: 'b-generic', pack_uom_id: 'u-box', conversion_factor: '10.000000', active: true, created_at: T0, updated_at: T0,
  item_code: 'PK-002', item_name: 'Pizza box', base_uom: 'PCS', item_active: true, brand_name: 'Generic / No Brand', brand_active: true, pack_uom_name: 'BOX', pack_uom_active: true,
};

// --- Batches (8.8) -----------------------------------------------------------

export const BATCH_ITEMS: BatchItem[] = [
  { item_id: 'item-dough', code: 'WIP-001', name: 'Dough ball', base_uom: 'PCS', packs: [{ id: 'pv-tray10', label: 'TRAY of 10', conversion_factor: '10.000000' }], last_used_at: T1 },
  { item_id: 'item-sauce', code: 'WIP-002', name: 'Pizza sauce', base_uom: 'KG', packs: [], last_used_at: null },
  { item_id: 'item-gravy', code: 'WIP-003', name: 'Karahi gravy', base_uom: 'KG', packs: [], last_used_at: null },
];

export function batchRow(overrides: Partial<BatchRow> = {}): BatchRow {
  return {
    id: 'b1', batch_number: 'PB-000123', kind: 'BATCH', location: { id: 'loc-upper-kitchen', name: 'Upper Kitchen' },
    item: { id: 'item-dough', code: 'WIP-001', name: 'Dough ball', base_uom: 'PCS' }, pack_variant_id: null, pack_label: null,
    quantity: '20.000000', quantity_base: '20.000000', note: null, reason: null, reversal_of: null, reversed_by: null,
    recorded_by: { id: 'user-kitchen', name: 'Upper Kitchen Login', role: 'KITCHEN' }, created_at: T1, business_date: '2026-12-13', can_reverse: true,
    ...overrides,
  };
}

/** POS-6 7.1 (docs/engineering/pos-6-contract.md): "Sold without recipe" answers. */
export const SOLD_NO_RECIPE: SoldWithoutRecipeRow = {
  kind: 'NO_RECIPE', target_kind: 'SIZE', target_id: 'size-tikka-s', item_name: 'Tikka Pizza', size_name: 'Small', department_name: 'Pizza',
  lines: 7, quantity: 9, first_at: '2026-12-14T07:10:00.000Z', last_at: '2026-12-15T09:30:00.000Z', has_recipe_now: false,
};
export const SOLD_ADDON: SoldWithoutRecipeRow = {
  kind: 'NO_RECIPE', target_kind: 'ADDON', target_id: 'addon-cheese', item_name: 'Extras', size_name: 'Extra cheese', department_name: null,
  lines: 3, quantity: 3, first_at: '2026-12-15T08:00:00.000Z', last_at: '2026-12-15T08:40:00.000Z', has_recipe_now: true,
};
export const SOLD_NO_LOCATION: SoldWithoutRecipeRow = {
  kind: 'NO_LOCATION', target_kind: 'SIZE', target_id: 'size-juice', item_name: 'Mango Juice', size_name: 'Regular', department_name: 'Juice',
  lines: 2, quantity: 2, first_at: '2026-12-15T06:00:00.000Z', last_at: '2026-12-15T06:20:00.000Z', has_recipe_now: false,
};
export const SOLD: SoldWithoutRecipe = { from: '2026-12-08T19:00:00.000Z', to: '2026-12-15T10:00:00.000Z', rows: [SOLD_NO_RECIPE, SOLD_ADDON, SOLD_NO_LOCATION], total_lines: 12 };
export const SOLD_EMPTY: SoldWithoutRecipe = { ...SOLD, rows: [], total_lines: 0 };

// --- Mahir 5.2 recipe groups (docs/engineering/mahir-5.2-recipe-tools-contract.md 3.1) ---

export const GROUP_BIRYANI: RecipeGroup = { id: 'g-biryani', name: 'Biryani', active: true, recipe_count: 4, created_at: T0, updated_at: T0 };
export const GROUP_PIZZA: RecipeGroup = { id: 'g-pizza', name: 'Pizza', active: true, recipe_count: 9, created_at: T0, updated_at: T0 };
export const GROUP_OLD: RecipeGroup = { id: 'g-old', name: 'Old menu', active: false, recipe_count: 1, created_at: T0, updated_at: T1 };
export const GROUPS: RecipeGroup[] = [GROUP_BIRYANI, GROUP_OLD, GROUP_PIZZA];

/** Default handlers for every route of 8.3, 8.4 and 8.8 (a test replaces what it checks). */
export function rcpRoutes(routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/inventory/recipes/summary': () => json(SUMMARY),
    'GET /api/inventory/recipes': () => json([ROW_LARGE, ROW_MEDIUM, ROW_SMALL_MISSING]),
    'GET /api/inventory/recipes/size-tikka-l': () => json(detail()),
    'GET /api/inventory/recipes/size-tikka-m': () => json(detail({ target: TARGET_MEDIUM })),
    'GET /api/inventory/recipes/size-tikka-s': () => json(EMPTY_DETAIL),
    'GET /api/inventory/recipes/size-tikka-l/versions': () => json([summaryOf(V4_PENDING), summaryOf(V3)]),
    'GET /api/inventory/recipe-versions/v4': () => json(REVIEW_V4),
    'GET /api/inventory/recipe-rates': () => json(RATES),
    'GET /api/inventory/recipe-changes': () => json([CHANGE_V4]),
    'GET /api/inventory/items': () => json(ITEMS),
    'GET /api/inventory/pack-variants': ({ url }) => json(url.searchParams.get('item_id') === 'item-box' ? [PACK_BOX10] : []),
    'GET /api/inventory/batch-items': () => json(BATCH_ITEMS),
    'GET /api/inventory/batches': () => json([batchRow()]),
    'GET /api/inventory/sales-without-recipe': () => json(SOLD_EMPTY),
    'GET /api/inventory/recipe-groups': () => json(GROUPS),
    ...routes,
  };
}

// --- Mahir 5.3 batch recipes (docs/engineering/mahir-5.3-batch-recipe-contract.md 3) ---

export const TARGET_RICE: RecipeTarget = {
  kind: 'BATCH', id: 'item-rice-batch', item_id: 'item-rice-batch', item_name: 'Biryani rice', item_name_ur: null, name: 'kg', name_ur: null,
  category_name: null, department_id: null, department_name: null, active: true,
};
export const TARGET_MASALA: RecipeTarget = { ...TARGET_RICE, id: 'item-masala', item_id: 'item-masala', item_name: 'Biryani masala' };

export const RICE_LINE = line({
  line_no: 1, item_id: 'item-basmati', item_code: 'RM-100', item_name: 'Basmati rice', item_type: 'RAW_MATERIAL', base_uom: 'kg',
  quantity: '8.000000', quantity_base: '8.000000', order_types: null, waste_pct: '2.00', quantity_stock_base: '8.160000',
});
export const MASALA_LINE = line({
  line_no: 2, item_id: 'item-masala', item_code: 'WIP-200', item_name: 'Biryani masala', item_type: 'WIP_SEMI_FINISHED', base_uom: 'kg',
  quantity: '0.500000', quantity_base: '0.500000', order_types: null, waste_pct: '0.00', quantity_stock_base: '0.500000',
});
export const RICE_HEADER = { output_quantity: '20.000000', output_uom: 'kg', extra_cost: '300.00', instructions: 'Chawal 30 minute bhigo kar.\nDum par 25 minute.' };

export const RICE_V1 = version({
  id: 'bv1', recipe_id: 'r-rice', version_no: 1, base_version_id: null, base_version_no: null, change_note: null,
  lines: [RICE_LINE, MASALA_LINE], batch: RICE_HEADER,
});

export function batchDetail(overrides: Partial<RecipeDetail> = {}): RecipeDetail {
  return detail({ target: TARGET_RICE, recipe_id: 'r-rice', active: RICE_V1, ...overrides });
}

export const BATCH_ROW_RICE = listRow(TARGET_RICE, { recipe_id: 'r-rice', active_version: { id: 'bv1', version_no: 1, line_count: 2, effective_from: T0, uses_no_stock: false, output_quantity: '20.000000' } });
export const BATCH_ROW_MASALA = listRow(TARGET_MASALA, { recipe_id: null, active_version: null });

export const ITEMS_WITH_BATCH: Item[] = [
  ...ITEMS,
  stockItem('item-rice-batch', 'WIP-100', 'Biryani rice', 'WIP_SEMI_FINISHED', 'kg'),
  stockItem('item-basmati', 'RM-100', 'Basmati rice', 'RAW_MATERIAL', 'kg'),
  stockItem('item-masala', 'WIP-200', 'Biryani masala', 'WIP_SEMI_FINISHED', 'kg'),
];
