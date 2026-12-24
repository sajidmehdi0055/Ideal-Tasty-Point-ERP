import type {
  AddonGroupRow,
  CategoryRow,
  DepartmentRow,
  MenuItem,
  MenuItemRow,
  PriceHistoryRow,
  PriceRow,
  SellingMenu,
  SetupRow,
  TableRow,
} from '../types';

/**
 * Typed fixtures for POS-1 (docs/engineering/pos-1-contract.md 5.2–5.6). The
 * values follow the contract's JSON examples ("Chicken Tikka Pizza" Medium
 * 1200 / Large 1650, "Deal 1" 1500 with a FIXED and a CHOICE part, "Extras"
 * with "Extra cheese" 150); the ids are the examples' prefixes without the
 * "…" (a URL path cannot carry it). The type checker keeps them true to types.ts.
 */
export const T0 = '2026-12-12T09:00:00.000Z';
export const T1 = '2026-12-12T10:30:00.000Z';

export const DEPT_PIZZA: DepartmentRow = {
  id: 'd1', name: 'Pizza', sort_order: 0, active: true, created_at: T0, updated_at: T0, active_item_count: 1, stock_location_id: null,
};
export const DEPT_DRINKS: DepartmentRow = {
  id: 'd2', name: 'Cold drinks', sort_order: 1, active: true, created_at: T0, updated_at: T0, active_item_count: 2, stock_location_id: null,
};
export const DEPT_OFF: DepartmentRow = {
  id: 'd3', name: 'Tandoor', sort_order: 2, active: false, created_at: T0, updated_at: T0, active_item_count: 0, stock_location_id: null,
};

export const COUNTER_1: SetupRow = { id: 'k1', name: 'POS 1', sort_order: 0, active: true, created_at: T0, updated_at: T0 };
export const TABLE_1: TableRow = { id: 't1', name: 'T1', hall_id: null, hall_name: null, seats: null, sort_order: 0, active: true, created_at: T0, updated_at: T0 };

export const CAT_PIZZA: CategoryRow = {
  id: 'c1', name: 'Pizza', name_ur: 'پیزا', sort_order: 0, active: true, color: null, active_item_count: 1, created_at: T0, updated_at: T0,
};
export const CAT_DEALS: CategoryRow = {
  id: 'c2', name: 'Deals', name_ur: null, sort_order: 1, active: true, color: null, active_item_count: 1, created_at: T0, updated_at: T0,
};
export const CAT_DRINKS: CategoryRow = {
  id: 'c3', name: 'Drinks', name_ur: null, sort_order: 2, active: true, color: null, active_item_count: 2, created_at: T0, updated_at: T0,
};

export const PIZZA_ROW: MenuItemRow = {
  id: 'a1', code: 'PZ-01', name: 'Chicken Tikka Pizza', name_ur: null, kind: 'ITEM',
  category_id: 'c1', category_name: 'Pizza', department_id: 'd1', department_name: 'Pizza',
  sort_order: 0, active: true, available: true, size_count: 2, price_from: '1200.00', price_to: '1650.00',
  addon_group_count: 1, sellable: true, not_sellable_reason: null, updated_at: T0,
};
export const PEPSI_ROW: MenuItemRow = {
  id: 'a2', code: null, name: 'Pepsi', name_ur: 'پیپسی', kind: 'ITEM',
  category_id: 'c3', category_name: 'Drinks', department_id: 'd2', department_name: 'Cold drinks',
  sort_order: 0, active: true, available: true, size_count: 1, price_from: '120.00', price_to: '120.00',
  addon_group_count: 0, sellable: false, not_sellable_reason: 'DEPARTMENT_INACTIVE', updated_at: T0,
};
export const DEAL_ROW: MenuItemRow = {
  id: 'de1', code: null, name: 'Deal 1', name_ur: null, kind: 'DEAL',
  category_id: 'c2', category_name: 'Deals', department_id: null, department_name: null,
  sort_order: 0, active: true, available: true, size_count: 1, price_from: '1500.00', price_to: '1500.00',
  addon_group_count: 0, sellable: true, not_sellable_reason: null, updated_at: T0,
};

export const PIZZA: MenuItem = {
  id: 'a1', code: 'PZ-01', name: 'Chicken Tikka Pizza', name_ur: null, kind: 'ITEM',
  category_id: 'c1', category_name: 'Pizza', category_active: true,
  department_id: 'd1', department_name: 'Pizza', department_active: true,
  sort_order: 0, active: true, available: true, sellable: true, not_sellable_reason: null,
  sizes: [
    { id: 'b1', name: 'Medium', name_ur: null, price: '1200.00', sort_order: 0, active: true, variant_id: null, used_in_deals: 1 },
    { id: 'b2', name: 'Large', name_ur: null, price: '1650.00', sort_order: 1, active: true, variant_id: null, used_in_deals: 0 },
  ],
  addon_groups: [{ addon_group_id: 'f1', name: 'Extras', name_ur: null, sort_order: 0, group_active: true }],
  deal_parts: null,
  created_at: T0, updated_at: T0,
};

/** The contract's `MenuItem` example (a deal), 5.5. */
export const DEAL: MenuItem = {
  id: 'de1', code: null, name: 'Deal 1', name_ur: null, kind: 'DEAL',
  category_id: 'c2', category_name: 'Deals', category_active: true,
  department_id: null, department_name: null, department_active: null,
  sort_order: 0, active: true, available: true, sellable: true, not_sellable_reason: null,
  sizes: [{ id: 'b0de', name: 'Regular', name_ur: null, price: '1500.00', sort_order: 0, active: true, variant_id: null, used_in_deals: 0 }],
  addon_groups: [],
  deal_parts: [
    {
      id: 'e1', label: 'Medium pizza', label_ur: null, quantity: 1, kind: 'FIXED', sort_order: 0,
      options: [{ id: 'o1', size_id: 'b1', item_id: 'a1', item_name: 'Chicken Tikka Pizza', size_name: 'Medium', price: '1200.00', extra_price: '0.00', sort_order: 0, offered: true }],
    },
    {
      id: 'e2', label: 'Drink', label_ur: null, quantity: 2, kind: 'CHOICE', sort_order: 1,
      options: [
        { id: 'o2', size_id: 'b3', item_id: 'a2', item_name: 'Pepsi', size_name: 'Regular', price: '120.00', extra_price: '0.00', sort_order: 0, offered: true },
        { id: 'o3', size_id: 'b4', item_id: 'a3', item_name: '7up', size_name: 'Regular', price: '120.00', extra_price: '0.00', sort_order: 1, offered: true },
      ],
    },
  ],
  created_at: T0, updated_at: T0,
};

export const EXTRAS: AddonGroupRow = {
  id: 'f1', name: 'Extras', name_ur: null, sort_order: 0, active: true, min_select: 0, max_select: null, item_count: 1, item_ids: ['a1'],
  addons: [{ id: 'f2', name: 'Extra cheese', name_ur: null, price: '150.00', sort_order: 0, active: true }],
  created_at: T0, updated_at: T0,
};
export const SAUCES: AddonGroupRow = {
  id: 'f3', name: 'Sauces', name_ur: 'چٹنی', sort_order: 1, active: true, min_select: 0, max_select: null, item_count: 0, item_ids: [],
  addons: [], created_at: T0, updated_at: T0,
};

export function priceRow(overrides: Partial<PriceRow> & Pick<PriceRow, 'id'>): PriceRow {
  return {
    target: 'SIZE', parent_id: 'a1', parent_name: 'Chicken Tikka Pizza', parent_name_ur: null, item_kind: 'ITEM',
    category_name: 'Pizza', name: 'Medium', name_ur: null, price: '1200.00', active: true, parent_active: true,
    last_changed_at: T0, last_changed_by_name: 'Imran Ahmed', ...overrides,
  };
}
export const PRICE_MEDIUM = priceRow({ id: 'b1' });
export const PRICE_LARGE = priceRow({ id: 'b2', name: 'Large', price: '1650.00' });
export const PRICE_PEPSI = priceRow({ id: 'b3', parent_id: 'a2', parent_name: 'Pepsi', category_name: 'Drinks', name: 'Regular', price: '120.00' });
export const PRICE_7UP = priceRow({ id: 'b4', parent_id: 'a3', parent_name: '7up', category_name: 'Drinks', name: 'Regular', price: '120.00' });
export const PRICE_CHEESE = priceRow({
  id: 'f2', target: 'ADDON', parent_id: 'f1', parent_name: 'Extras', item_kind: null, category_name: null, name: 'Extra cheese', price: '150.00',
});

export const HISTORY_1: PriceHistoryRow = {
  id: 'h2', target: 'SIZE', target_id: 'b2', parent_name: 'Chicken Tikka Pizza', name: 'Large',
  old_price: '1600.00', new_price: '1650.00', source: 'SCREEN', changed_by: 'user-owner', changed_by_name: 'Imran Ahmed', changed_at: T1,
};
export const HISTORY_0: PriceHistoryRow = {
  id: 'h1', target: 'SIZE', target_id: 'b2', parent_name: 'Chicken Tikka Pizza', name: 'Large',
  old_price: null, new_price: '1600.00', source: 'IMPORT', changed_by: 'user-owner', changed_by_name: 'Imran Ahmed', changed_at: T0,
};

/** The contract's `GET /api/pos/menu` body example, 5.3. */
export const SELLING_MENU: SellingMenu = {
  menu_version: '58',
  departments: [{ id: 'd1', name: 'Pizza' }, { id: 'd2', name: 'Cold drinks' }],
  categories: [
    {
      id: 'c1', name: 'Pizza', name_ur: 'پیزا',
      items: [{
        id: 'a1', code: 'PZ-01', kind: 'ITEM', name: 'Chicken Tikka Pizza', name_ur: null, department_id: 'd1',
        sizes: [
          { id: 'b1', name: 'Medium', name_ur: null, price: '1200.00' },
          { id: 'b2', name: 'Large', name_ur: null, price: '1650.00' },
        ],
        addon_group_ids: ['f1'],
        deal_parts: null,
      }],
    },
    {
      id: 'c2', name: 'Deals', name_ur: null,
      items: [{
        id: 'de1', code: null, kind: 'DEAL', name: 'Deal 1', name_ur: null, department_id: null,
        sizes: [{ id: 'b0de', name: 'Regular', name_ur: null, price: '1500.00' }],
        addon_group_ids: [],
        deal_parts: [
          {
            id: 'e1', label: 'Medium pizza', label_ur: null, quantity: 1, kind: 'FIXED',
            options: [{ size_id: 'b1', item_id: 'a1', item_name: 'Chicken Tikka Pizza', item_name_ur: null, size_name: 'Medium', size_name_ur: null, department_id: 'd1', addon_group_ids: ['f1'], extra_price: '0.00' }],
          },
          {
            id: 'e2', label: 'Drink', label_ur: null, quantity: 2, kind: 'CHOICE',
            options: [
              { size_id: 'b3', item_id: 'a2', item_name: 'Pepsi', item_name_ur: null, size_name: 'Regular', size_name_ur: null, department_id: 'd2', addon_group_ids: [], extra_price: '0.00' },
              { size_id: 'b4', item_id: 'a3', item_name: '7up', item_name_ur: null, size_name: 'Regular', size_name_ur: null, department_id: 'd2', addon_group_ids: [], extra_price: '0.00' },
            ],
          },
        ],
      }],
    },
  ],
  addon_groups: [
    { id: 'f1', name: 'Extras', name_ur: null, addons: [{ id: 'f2', name: 'Extra cheese', name_ur: null, price: '150.00' }] },
  ],
};

export const ALL_POS = ['menu.view', 'menu.manage', 'menu.price', 'pos.setup'];
