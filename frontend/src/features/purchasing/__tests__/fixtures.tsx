import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { vi } from 'vitest';
import { ToastProvider } from '../../../design-system/components';
import type { CurrentUser, PermissionCode } from '../../../lib/auth-types';
import { TestAuthProvider, fakeUser } from '../../../test/auth';
import * as uomApi from '../../catalog-settings/uom/api';
import type { Uom } from '../../catalog-settings/uom/types';
import * as itemsApi from '../../items/api';
import type { Item } from '../../items/types';
import * as api from '../api';
import type {
  Brand,
  PackVariantView,
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseOrderLineView,
  PurchaseOrderSummary,
  PurchaseOrderView,
  PurchaseRecordView,
  PurchaseSummary,
  Supplier,
} from '../types';

const T = '2026-11-01T05:00:00Z';
/** 09 Dec 2026, 15:00 in Karachi. */
export const NOW = new Date('2026-12-09T10:00:00Z');
export const TODAY = '2026-12-09';

export function item(id: string, name: string, code: string, uom: string, active = true): Item {
  return {
    id,
    item_code: code,
    item_name: name,
    primary_item_type: 'RAW_MATERIAL',
    base_uom: uom,
    brand: 'Generic / No Brand',
    branch_id: 'branch-main',
    active,
    created_at: T,
    updated_at: T,
  };
}

export const RICE = item('item-rice', 'Basmati Rice', 'ITM-000004', 'KG');
export const GHEE = item('item-ghee', 'Ghee', 'ITM-000002', 'KG');
export const CHICKEN = item('item-chicken', 'Chicken', 'ITM-000007', 'KG');
export const ITEMS = [RICE, GHEE, CHICKEN];

const uom = (id: string, name: string, unit_type: Uom['unit_type']): Uom => ({ id, name, unit_type, active: true, created_at: T, updated_at: T });
export const UOMS = [uom('uom-kg', 'KG', 'WEIGHT'), uom('uom-bag', 'BAG', 'PACKAGING'), uom('uom-tin', 'TIN', 'PACKAGING')];

const brand = (id: string, name: string): Brand => ({ id, name, active: true, created_at: T, updated_at: T });
export const GUARD = brand('brand-guard', 'Guard');
export const DALDA = brand('brand-dalda', 'Dalda');
export const GENERIC = brand('brand-generic', 'Generic / No Brand');
export const BRANDS = [GUARD, DALDA, GENERIC];

const ALL_BRANDS: Record<string, string> = { 'brand-guard': 'Guard', 'brand-dalda': 'Dalda', 'brand-generic': 'Generic / No Brand', 'brand-old': 'Old Brand' };
const ALL_UNITS: Record<string, string> = { 'uom-kg': 'KG', 'uom-bag': 'BAG', 'uom-tin': 'TIN', 'uom-old-sack': 'OLD SACK' };

/** A pack variant as the API sends it (ADR-0021: with item, brand and unit names). */
const pack = (id: string, itemId: string, brandId: string, uomId: string, factor: string, active = true): PackVariantView => {
  const owner = ITEMS.find(entry => entry.id === itemId)!;
  return {
    id,
    item_id: itemId,
    brand_id: brandId,
    pack_uom_id: uomId,
    conversion_factor: factor,
    active,
    created_at: T,
    updated_at: T,
    item_code: owner.item_code,
    item_name: owner.item_name,
    base_uom: owner.base_uom,
    item_active: owner.active,
    brand_name: ALL_BRANDS[brandId] ?? 'Brand',
    brand_active: brandId !== 'brand-old',
    pack_uom_name: ALL_UNITS[uomId] ?? 'PACK',
    pack_uom_active: uomId !== 'uom-old-sack',
  };
};
export const RICE_GUARD_BAG = pack('pv-rice-guard', 'item-rice', 'brand-guard', 'uom-bag', '25.000000');
export const RICE_GENERIC_BAG = pack('pv-rice-generic', 'item-rice', 'brand-generic', 'uom-bag', '50.000000', false);
export const GHEE_DALDA_TIN = pack('pv-ghee-dalda', 'item-ghee', 'brand-dalda', 'uom-tin', '16.000000');
export const CHICKEN_KG = pack('pv-chicken-kg', 'item-chicken', 'brand-generic', 'uom-kg', '1.000000');
export const PACKS = [RICE_GUARD_BAG, RICE_GENERIC_BAG, GHEE_DALDA_TIN, CHICKEN_KG];
/** Inactive brand / pack unit (ADR-0016 D-02), not in the default masters. */
export const OLD_BRAND: Brand = { ...brand('brand-old', 'Old Brand'), active: false };
export const OLD_UOM: Uom = { ...uom('uom-old-sack', 'OLD SACK', 'PACKAGING'), active: false };
export const RICE_OLD_BRAND_TIN = pack('pv-rice-old-brand', 'item-rice', 'brand-old', 'uom-tin', '20.000000');
export const RICE_GUARD_OLD_UNIT = pack('pv-rice-old-unit', 'item-rice', 'brand-guard', 'uom-old-sack', '40.000000');

const supplier = (id: string, name: string, type: Supplier['type'], active = true): Supplier => ({
  id,
  name,
  contact: null,
  type,
  active,
  created_at: T,
  updated_at: T,
});
export const AL_REHMAN = supplier('sup-alrehman', 'Al-Rehman Traders', 'CASH');
export const KARACHI_WHOLESALE = supplier('sup-khi', 'Karachi Wholesale', 'CREDIT');
export const OLD_SUPPLIER = supplier('sup-old', 'Old Mandi Supplier', 'CASH', false);
export const SUPPLIERS = [AL_REHMAN, KARACHI_WHOLESALE, OLD_SUPPLIER];

export function record(
  id: string,
  supplierId: string,
  packVariant: PackVariantView,
  quantity: string,
  rate: string,
  date: string,
): PurchaseRecordView {
  return {
    id,
    supplier_id: supplierId,
    item_id: packVariant.item_id,
    brand_id: packVariant.brand_id,
    pack_variant_id: packVariant.id,
    quantity,
    rate,
    purchase_date: date,
    created_at: `${date}T06:00:00Z`,
    supplier_name: SUPPLIERS.find(entry => entry.id === supplierId)?.name ?? 'Supplier',
    item_code: packVariant.item_code,
    item_name: packVariant.item_name,
    base_uom: packVariant.base_uom,
    brand_name: packVariant.brand_name,
    pack_uom_name: packVariant.pack_uom_name,
    conversion_factor: packVariant.conversion_factor,
  };
}

export const RECORDS = [
  record('pr-3', 'sup-alrehman', RICE_GUARD_BAG, '4.000000', '7800.000000', '2026-12-08'),
  record('pr-2', 'sup-khi', GHEE_DALDA_TIN, '2.000000', '8950.000000', '2026-12-05'),
  record('pr-1', 'sup-khi', RICE_GUARD_BAG, '6.000000', '7500.000000', '2026-11-28'),
];

/** What `GET /purchases` answers over `rows` for a query (server filters and search; one page; summary when asked). */
export function purchasePage(
  rows: PurchaseRecordView[],
  query: { supplier_id?: string; search?: string; summary?: boolean } = {},
): { rows: PurchaseRecordView[]; nextCursor: string | null; summary: PurchaseSummary | null } {
  const term = query.search?.toLowerCase();
  const matching = rows.filter(
    row =>
      (!query.supplier_id || row.supplier_id === query.supplier_id) &&
      (!term ||
        [row.item_name, row.item_code, row.supplier_name, row.brand_name, row.pack_uom_name].some(text => text.toLowerCase().includes(term))),
  );
  const summary: PurchaseSummary = {
    record_count: rows.length,
    item_count: new Set(rows.map(row => row.item_id)).size,
    pack_variant_count: new Set(rows.map(row => row.pack_variant_id)).size,
    supplier_count: new Set(rows.map(row => row.supplier_id)).size,
    latest: rows[0] ? { purchase_date: rows[0].purchase_date, rate: rows[0].rate } : null,
  };
  return { rows: matching, nextCursor: null, summary: query.summary ? summary : null };
}

export function summary(id: string, number: string, status: PurchaseOrderSummary['status'], lines = 2, receipts = 0): PurchaseOrderSummary {
  return {
    id,
    po_number: number,
    supplier_id: 'sup-alrehman',
    supplier_name: 'Al-Rehman Traders',
    order_date: '2026-12-01',
    status,
    line_count: lines,
    receipt_count: receipts,
    created_at: T,
    updated_at: T,
  };
}

export const SUMMARIES = [
  summary('po-3', 'PO-000003', 'ISSUED'),
  summary('po-2', 'PO-000002', 'PARTIALLY_RECEIVED', 2, 1),
  summary('po-1', 'PO-000001', 'CANCELLED', 1, 0),
];

/** The names the API adds to a PO line (ADR-0021). */
export function labelLine(line: PurchaseOrderLine): PurchaseOrderLineView {
  const packVariant = [...PACKS, RICE_OLD_BRAND_TIN, RICE_GUARD_OLD_UNIT].find(entry => entry.id === line.pack_variant_id)!;
  return {
    ...line,
    item_code: packVariant.item_code,
    item_name: packVariant.item_name,
    base_uom: packVariant.base_uom,
    brand_name: packVariant.brand_name,
    pack_uom_name: packVariant.pack_uom_name,
    conversion_factor: packVariant.conversion_factor,
  };
}

export function order(status: PurchaseOrder['status'], overrides: Partial<PurchaseOrderView> = {}): PurchaseOrderView {
  const received = status === 'ISSUED' || status === 'CANCELLED' ? '0.000000' : '4.000000';
  return {
    id: 'po-3',
    po_number: 'PO-000003',
    branch_id: 'branch-main',
    supplier_id: 'sup-alrehman',
    supplier_name: 'Al-Rehman Traders',
    order_date: '2026-12-01',
    status,
    status_reason: null,
    revision: 1,
    created_at: T,
    updated_at: T,
    lines: [
      labelLine({
        id: 'pol-1',
        line_no: 1,
        item_id: 'item-rice',
        brand_id: 'brand-guard',
        pack_variant_id: 'pv-rice-guard',
        ordered_quantity: '10.000000',
        rate: '7800.000000',
        received_quantity: received,
        pending_quantity: status === 'ISSUED' || status === 'CANCELLED' ? '10.000000' : '6.000000',
        excess_quantity: '0.000000',
      }),
      labelLine({
        id: 'pol-2',
        line_no: 2,
        item_id: 'item-ghee',
        brand_id: 'brand-dalda',
        pack_variant_id: 'pv-ghee-dalda',
        ordered_quantity: '2.000000',
        rate: null,
        received_quantity: status === 'ISSUED' || status === 'CANCELLED' ? '0.000000' : '3.000000',
        pending_quantity: status === 'ISSUED' || status === 'CANCELLED' ? '2.000000' : '0.000000',
        excess_quantity: status === 'ISSUED' || status === 'CANCELLED' ? '0.000000' : '1.000000',
      }),
    ],
    receipts:
      status === 'ISSUED' || status === 'CANCELLED'
        ? []
        : [{ id: 'gr-1', receipt_date: '2026-12-03', supplier_bill_no: 'INV-778', created_at: '2026-12-03T07:00:00Z' }],
    ...overrides,
  };
}

/** Wires the mocked master-data lists (items, units, brands, pack variants, suppliers). */
export function mockMasters() {
  vi.mocked(api.listSuppliers).mockResolvedValue(SUPPLIERS);
  vi.mocked(api.listBrands).mockResolvedValue(BRANDS);
  vi.mocked(api.listPackVariants).mockResolvedValue(PACKS);
  vi.mocked(uomApi.listUoms).mockResolvedValue(UOMS);
  vi.mocked(itemsApi.listItems).mockImplementation(async query => {
    const term = (query?.search ?? '').toLowerCase();
    const items = ITEMS.filter(
      entry =>
        (query?.active === undefined || entry.active === query.active) &&
        (entry.item_name.toLowerCase().includes(term) || entry.item_code.toLowerCase().includes(term)),
    );
    return { items, truncated: false };
  });
  vi.mocked(itemsApi.getItem).mockImplementation(async id => {
    const found = ITEMS.find(entry => entry.id === id);
    if (!found) throw new Error('not found');
    return found;
  });
}

export function userWith(permissions: PermissionCode[]): CurrentUser {
  return fakeUser('STORE_KEEPER', { permissions });
}

/** Renders `ui` at `path` (with `pattern` as the route) for a user, with toasts and a data router. */
export function renderAt(ui: ReactNode, { path = '/', pattern = '*', user = fakeUser('OWNER') }: { path?: string; pattern?: string; user?: CurrentUser } = {}) {
  const others = [
    { path: '/purchase-orders/:id', element: <p>PO detail route</p> },
    { path: '/receiving', element: <p>Receiving route</p> },
  ].filter(route => route.path !== pattern);
  const router = createMemoryRouter([{ path: pattern, element: ui }, ...others], { initialEntries: [path] });
  return {
    router,
    ...render(
      <ToastProvider>
        <TestAuthProvider user={user}>
          <RouterProvider router={router} />
        </TestAuthProvider>
      </ToastProvider>,
    ),
  };
}
