import type { Uom } from '../../../catalog-settings/uom/types';
import type { Item } from '../../../items/types';
import type {
  Brand,
  GoodsReceipt,
  GoodsReceiptSummary,
  PackVariant,
  PurchaseOrder,
  PurchaseOrderSummary,
  Supplier,
} from '../types';

const T = '2026-12-01T05:00:00Z';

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

export const GHEE = item('item-ghee', 'Ghee', 'GH-001', 'KG');
export const RICE = item('item-rice', 'Basmati Rice', 'RC-001', 'KG');
export const CHICKEN = item('item-chicken', 'Chicken', 'CH-001', 'KG');
export const ITEMS = [RICE, CHICKEN, GHEE];

export const AL_REHMAN: Supplier = { id: 'sup-1', name: 'Al-Rehman Traders', contact: null, type: 'WHOLESALER', active: true };
export const KARACHI_MEAT: Supplier = { id: 'sup-2', name: 'Karachi Meat Co', contact: null, type: 'WHOLESALER', active: true };
export const OLD_SUPPLIER: Supplier = { id: 'sup-3', name: 'Old Supplier', contact: null, type: 'WHOLESALER', active: false };
export const SUPPLIERS = [KARACHI_MEAT, OLD_SUPPLIER, AL_REHMAN];

export const BRANDS: Brand[] = [
  { id: 'brand-dalda', name: 'Dalda', active: true },
  { id: 'brand-guard', name: 'Guard', active: true },
  { id: 'brand-generic', name: 'Generic / No Brand', active: true },
];

function uom(id: string, name: string): Uom {
  return { id, name, unit_type: 'PACKAGING', active: true, created_at: T, updated_at: T };
}
export const UOMS: Uom[] = [uom('uom-tin', 'Tin'), uom('uom-bag', 'Bag'), uom('uom-carton', 'Carton')];

function pack(id: string, itemId: string, brandId: string, uomId: string, factor: string, active = true): PackVariant {
  return { id, item_id: itemId, brand_id: brandId, pack_uom_id: uomId, conversion_factor: factor, active };
}
export const GHEE_TIN = pack('pack-ghee-tin', GHEE.id, 'brand-dalda', 'uom-tin', '16.000000');
export const RICE_BAG = pack('pack-rice-bag', RICE.id, 'brand-guard', 'uom-bag', '25.000000');
export const RICE_BAG_SMALL = pack('pack-rice-bag-10', RICE.id, 'brand-guard', 'uom-bag', '10.000000');
export const RICE_OLD_BAG = pack('pack-rice-old', RICE.id, 'brand-generic', 'uom-bag', '40.000000', false);
export const PACKS = [GHEE_TIN, RICE_BAG, RICE_BAG_SMALL, RICE_OLD_BAG];

export const RECEIPT_DIRECT: GoodsReceiptSummary = {
  id: 'rcpt-1',
  supplier_id: AL_REHMAN.id,
  supplier_name: AL_REHMAN.name,
  location_id: 'loc-main',
  location_name: 'Main Store',
  receipt_date: '2026-12-08',
  supplier_bill_no: 'INV-778',
  purchase_order_id: null,
  po_number: null,
  line_count: 2,
  created_at: '2026-12-08T06:15:00Z',
};

export const RECEIPT_PO: GoodsReceiptSummary = {
  id: 'rcpt-2',
  supplier_id: KARACHI_MEAT.id,
  supplier_name: KARACHI_MEAT.name,
  location_id: 'loc-f1',
  location_name: 'Freezer 1',
  receipt_date: '2026-11-20',
  supplier_bill_no: null,
  purchase_order_id: 'po-10',
  po_number: 'PO-000010',
  line_count: 1,
  created_at: '2026-11-20T09:00:00Z',
};

export const RECEIPTS = [RECEIPT_DIRECT, RECEIPT_PO];

export const RECEIPT_DIRECT_DETAIL: GoodsReceipt = {
  id: RECEIPT_DIRECT.id,
  supplier_id: AL_REHMAN.id,
  location_id: 'loc-main',
  receipt_date: '2026-12-08',
  supplier_bill_no: 'INV-778',
  purchase_order_id: null,
  created_at: '2026-12-08T06:15:00Z',
  lines: [
    {
      id: 'rl-1',
      line_no: 1,
      item_id: GHEE.id,
      brand_id: 'brand-dalda',
      pack_variant_id: GHEE_TIN.id,
      pack_quantity: '2.000000',
      conversion_factor: '16.000000',
      base_quantity: '32.000000',
      rate: '5400.000000',
      purchase_record_id: 'pr-1',
      stock_movement_id: 'mv-1',
      purchase_order_line_id: null,
    },
    {
      id: 'rl-2',
      line_no: 2,
      item_id: RICE.id,
      brand_id: 'brand-guard',
      pack_variant_id: RICE_BAG.id,
      pack_quantity: '4.000000',
      conversion_factor: '25.000000',
      base_quantity: '100.000000',
      rate: '7250.500000',
      purchase_record_id: 'pr-2',
      stock_movement_id: 'mv-2',
      purchase_order_line_id: null,
    },
  ],
};

function poSummary(id: string, number: string, supplier: Supplier, status: PurchaseOrderSummary['status'], date: string): PurchaseOrderSummary {
  return {
    id,
    po_number: number,
    supplier_id: supplier.id,
    supplier_name: supplier.name,
    order_date: date,
    status,
    line_count: 2,
    receipt_count: status === 'ISSUED' ? 0 : 1,
    created_at: T,
    updated_at: T,
  };
}

export const PO_12 = poSummary('po-12', 'PO-000012', AL_REHMAN, 'ISSUED', '2026-12-05');
export const PO_10 = poSummary('po-10', 'PO-000010', KARACHI_MEAT, 'PARTIALLY_RECEIVED', '2026-11-18');
export const PO_9 = poSummary('po-9', 'PO-000009', AL_REHMAN, 'RECEIVED', '2026-11-01');
export const PO_8 = poSummary('po-8', 'PO-000008', AL_REHMAN, 'CANCELLED', '2026-10-01');
export const PURCHASE_ORDERS = [PO_12, PO_10, PO_9, PO_8];
/** An open order whose supplier has since been deactivated (ADR-0016 D-02). */
export const PO_OLD_SUPPLIER = poSummary('po-11', 'PO-000011', OLD_SUPPLIER, 'ISSUED', '2026-12-01');

export const PO_12_DETAIL: PurchaseOrder = {
  id: PO_12.id,
  po_number: PO_12.po_number,
  branch_id: 'branch-main',
  supplier_id: AL_REHMAN.id,
  order_date: '2026-12-05',
  status: 'ISSUED',
  status_reason: null,
  revision: 1,
  created_at: T,
  updated_at: T,
  lines: [
    {
      id: 'pol-rice',
      line_no: 1,
      item_id: RICE.id,
      brand_id: 'brand-guard',
      pack_variant_id: RICE_BAG.id,
      ordered_quantity: '10.000000',
      rate: '7200.000000',
      received_quantity: '0.000000',
      pending_quantity: '10.000000',
      excess_quantity: '0.000000',
    },
    {
      id: 'pol-ghee',
      line_no: 2,
      item_id: GHEE.id,
      brand_id: 'brand-dalda',
      pack_variant_id: GHEE_TIN.id,
      ordered_quantity: '4.000000',
      rate: null,
      received_quantity: '0.000000',
      pending_quantity: '4.000000',
      excess_quantity: '0.000000',
    },
  ],
};

export const PO_9_DETAIL: PurchaseOrder = {
  ...PO_12_DETAIL,
  id: PO_9.id,
  po_number: PO_9.po_number,
  order_date: PO_9.order_date,
  status: 'RECEIVED',
};
