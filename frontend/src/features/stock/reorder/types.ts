import type { ItemStockStatus } from '../../items/types';

/** Mahir 4.1 Reorder list (docs/engineering/mahir-4.1-prices-levels-contract.md 5.4, D-7). Quantities in the base unit. */
export interface ReorderLastPurchase {
  supplier_id: string;
  supplier_name: string;
  supplier_active: boolean;
  brand_id: string;
  brand_name: string;
  pack_variant_id: string;
  pack_uom_name: string;
  conversion_factor: string;
  pack_active: boolean;
  /** Rate per pack of that purchase; only for purchase.view (absent otherwise). */
  rate?: string;
}

export interface ReorderRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  category_name: string | null;
  store_stock: string;
  alert_qty: string | null;
  reorder_qty: string | null;
  max_qty: string | null;
  status: ItemStockStatus;
  suggested_qty: string | null;
  last_purchase: ReorderLastPurchase | null;
}
