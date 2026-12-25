// Types mirror the backend contract on main (S-04 + S-05/S-07 movement types,
// ADR-0008): backend/src/inventory/domain/stock-location.ts and stock.ts.
// Quantities are decimal strings in the item's Base UOM — never JSON numbers.

export const LOCATION_TYPES = ['STORE', 'KITCHEN', 'FREEZER'] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const LOCATION_TYPE_LABELS: Record<LocationType, string> = {
  STORE: 'Store',
  KITCHEN: 'Kitchen',
  FREEZER: 'Freezer',
};

export interface StockLocation {
  id: string;
  branch_id: string;
  name: string;
  location_type: LocationType;
  parent_id: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface StockLocationInput {
  name: string;
  location_type: LocationType;
  parent_id?: string;
}

export interface StockLocationPatch {
  name?: string;
  active?: boolean;
}

export const MOVEMENT_TYPES = [
  'OPENING',
  'ADJUSTMENT',
  'RECEIPT',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'TRANSFER_RETURN',
  // ADR-0018: the extra received over the sent quantity, taken out of the sending location.
  'TRANSFER_EXCESS_OUT',
  // RCP-1 / PRD-0 (rcp-1-prd-0-contract 2.2, 8.8): an Upper Kitchen batch and its reversal.
  'PRODUCTION_OUTPUT',
  'PRODUCTION_REVERSAL',
  // Mahir 5.4 (mahir-5.4-production-contract 1.4, 1.6): an input used by a finalized production and its return on reversal.
  'PRODUCTION_INPUT',
  'PRODUCTION_INPUT_REVERSAL',
  // POS-6 (pos-6-contract 7.5, ADR-0025): a sale's deduction at the department location and its take-back.
  'SALE',
  'SALE_REVERSAL',
  // Mahir 5.5 (mahir-5.5-wastage-contract 1.3): an approved wastage entry's deduction (WST-000001).
  'WASTAGE',
  // Mahir 4.3 (mahir-4.3-purchase-demand-return-contract 4.1): goods sent back to the supplier (RT-000001).
  'PURCHASE_RETURN',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export interface StockMovement {
  id: string;
  item_id: string;
  location_id: string;
  movement_type: MovementType;
  quantity_delta: string;
  reason: string | null;
  created_at: string;
}

export interface StockBalance {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  location_id: string;
  location_name: string;
  quantity: string;
  /** Live data (L2): the pair's highest ledger number = its STOCK_POSITION version; absent from older servers. */
  live_version?: string;
}

/** ADR-0018 D-03: `GET /api/stock/negative-balances` row (permission `stock.negative.view`). */
export interface NegativeStockBalance extends StockBalance {
  /** When the current run below zero started. */
  negative_since: string;
  last_movement: {
    id: string;
    movement_type: MovementType;
    quantity_delta: string;
    created_at: string;
  };
}

export interface StockQuery {
  item_id?: string;
  location_id?: string;
}

export interface StockAdjustmentInput {
  item_id: string;
  location_id: string;
  quantity_delta: string;
  reason: string;
}

/** `POST /api/inventory/stock/opening` — quantity is a positive decimal string in the item's Base UOM. */
export interface OpeningStockInput {
  item_id: string;
  location_id: string;
  quantity: string;
}

// Stock transfers (S-07, ADR-0011) — only the list summary is read here, for
// the Stock Ledger "Transfers in transit" tile. Mirrors StockTransferSummary in
// backend/src/inventory/domain/stock-transfer.ts.
export const STOCK_TRANSFER_STATUSES = ['SENT', 'RECEIVED', 'CANCELLED'] as const;
export type StockTransferStatus = (typeof STOCK_TRANSFER_STATUSES)[number];

export interface StockTransferSummary {
  id: string;
  transfer_number: string;
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  status: StockTransferStatus;
  /** ADR-0019 D-03: the kitchen demand it was sent from (REQ-…); null on a direct transfer (older servers: absent). */
  requisition_number?: string | null;
  line_count: number;
  created_at: string;
  updated_at: string;
  /** Live data (live-data-events design 4.3): bumped on every change of the record; newer wins. Absent from older servers. */
  live_version?: string;
  /** Mahir 4.5 (issuance contract 4.1a): who sent it, the cancel reason, the newest settlement time (null while SENT). Absent from older servers. */
  created_by_name?: string | null;
  status_reason?: string | null;
  settled_at?: string | null;
}

/**
 * POS-6 department-location report (docs/engineering/pos-6-contract.md 7.2,
 * rule 10): `GET /api/inventory/sales-usage`, grouped by the location stored
 * on each consumption. Shapes copied from the contract.
 */
export interface SalesUsageLocation {
  location_id: string; location_name: string;
  counts: { deducted: number; from_spare: number; no_recipe: number; reversed: number };   // consumptions in range by kind; reversed counted separately
  items: { item_id: string; item_code: string; item_name: string; base_uom: string;
           sold: string; reversed: string; net: string }[];   // Σ SALE, Σ SALE_REVERSAL (base unit, 6 decimals as text)
}
export interface SalesUsage { from: string; to: string; locations: SalesUsageLocation[] }

export interface SalesUsageQuery {
  from: string;
  to: string;
  location_id?: string | undefined;
}
