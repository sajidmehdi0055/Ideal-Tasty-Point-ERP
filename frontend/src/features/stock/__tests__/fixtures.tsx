import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import type { CurrentUser, Role } from '../../../lib/auth-types';
import { TestAuthProvider, fakeUser } from '../../../test/auth';
import type { SavedStockMovement, StockMovementRow } from '../api';
import type { StockBalance, StockLocation, StockMovement } from '../types';

const T = '2026-09-26T00:00:00Z';

export function location(
  id: string,
  name: string,
  type: StockLocation['location_type'],
  parent: string | null = null,
  active = true,
): StockLocation {
  return { id, branch_id: 'branch-main', name, location_type: type, parent_id: parent, active, created_at: T, updated_at: T };
}

export const MAIN = location('loc-main', 'Main Store', 'STORE');
export const FREEZER_1 = location('loc-f1', 'Freezer 1', 'FREEZER', 'loc-main');
export const FREEZER_2 = location('loc-f2', 'Freezer 2', 'FREEZER', 'loc-main');
export const LOWER = location('loc-lower', 'Lower Kitchen', 'KITCHEN');
export const LOWER_FREEZER_B = location('loc-lfb', 'Lower Kitchen Freezer B', 'FREEZER', 'loc-lower', false);
export const OLD_STORE = location('loc-old', 'Old Store', 'STORE', null, false);
export const LOCATIONS = [MAIN, FREEZER_1, FREEZER_2, LOWER, LOWER_FREEZER_B, OLD_STORE];

export function balance(
  itemId: string,
  name: string,
  code: string,
  uom: string,
  loc: StockLocation,
  quantity: string,
): StockBalance {
  return {
    item_id: itemId,
    item_code: code,
    item_name: name,
    base_uom: uom,
    location_id: loc.id,
    location_name: loc.name,
    quantity,
  };
}

export const OIL_MAIN = balance('item-oil', 'Cooking Oil', 'CO-001', 'LITER', MAIN, '72.000000');
export const RICE_MAIN = balance('item-rice', 'Basmati Rice', 'RC-001', 'KG', MAIN, '125.000000');
export const SUGAR_MAIN_ZERO = balance('item-sugar', 'Sugar', 'SG-001', 'KG', MAIN, '0.000000');
export const CHICKEN_F1 = balance('item-chicken', 'Chicken Breast', 'CH-003', 'KG', FREEZER_1, '38.500000');
export const OIL_LOWER = balance('item-oil', 'Cooking Oil', 'CO-001', 'LITER', LOWER, '14.500000');
export const BALANCES = [OIL_MAIN, RICE_MAIN, SUGAR_MAIN_ZERO, CHICKEN_F1, OIL_LOWER];

/** Display fields the movements API sends with each row (ADR-0021), by fixture item id. */
const FIXTURE_ITEMS: Record<string, { item_code: string; item_name: string; base_uom: string }> = {
  'item-oil': { item_code: 'CO-001', item_name: 'Cooking Oil', base_uom: 'LITER' },
  'item-rice': { item_code: 'RC-001', item_name: 'Basmati Rice', base_uom: 'KG' },
  'item-sugar': { item_code: 'SG-001', item_name: 'Sugar', base_uom: 'KG' },
  'item-chicken': { item_code: 'CH-003', item_name: 'Chicken Breast', base_uom: 'KG' },
};

export function movement(
  id: string,
  itemId: string,
  loc: StockLocation,
  type: StockMovement['movement_type'],
  delta: string,
  reason: string | null,
  createdAt: string,
): StockMovementRow {
  const item = FIXTURE_ITEMS[itemId] ?? { item_code: 'XX-000', item_name: 'Unknown', base_uom: 'KG' };
  return {
    id,
    item_id: itemId,
    location_id: loc.id,
    movement_type: type,
    quantity_delta: delta,
    reason,
    created_at: createdAt,
    ledger_seq: null,
    ...item,
    location_name: loc.name,
    batch_number: null,
  };
}

/** An opening / adjustment answer: the movement and the balance the server read right after it. */
export function saved(row: StockMovementRow, balanceAfter: string): SavedStockMovement {
  return { ...row, balance_after: balanceAfter };
}

/** What the paged movements endpoint answers for `query`, over `rows` (server filters, one page). */
export function movementPage(
  rows: StockMovementRow[],
  query: { item_id?: string; location_id?: string; movement_type?: string; search?: string } = {},
) {
  const term = query.search?.toLowerCase();
  return {
    rows: rows.filter(
      row =>
        (!query.item_id || row.item_id === query.item_id) &&
        (!query.location_id || row.location_id === query.location_id) &&
        (!query.movement_type || row.movement_type === query.movement_type) &&
        (!term || row.item_name.toLowerCase().includes(term) || row.item_code.toLowerCase().includes(term)),
    ),
    nextCursor: null,
  };
}

/** A role (with its ADR-0015 default permissions) or a full fake user (explicit permissions). */
export type Who = Role | CurrentUser;
const asUser = (who: Who) => (typeof who === 'string' ? fakeUser(who) : who);

/** Renders as a fake signed-in user (default Owner) inside a router. */
export function renderWithSession(ui: ReactNode, role: Who = 'OWNER') {
  return render(
    <TestAuthProvider user={asUser(role)}>
      <MemoryRouter>{ui}</MemoryRouter>
    </TestAuthProvider>,
  );
}

/** Like renderWithSession, plus a ToastProvider so success toasts can be asserted (UI-REFRESH-001). */
export function renderWithProviders(ui: ReactNode, role: Who = 'OWNER') {
  return render(
    <ToastProvider>
      <TestAuthProvider user={asUser(role)}>
        <MemoryRouter>{ui}</MemoryRouter>
      </TestAuthProvider>
    </ToastProvider>,
  );
}
