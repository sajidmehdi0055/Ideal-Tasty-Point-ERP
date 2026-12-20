// Mirrors `/api/inventory/purchase-demands` (docs/engineering/mahir-4.3-purchase-demand-return-contract.md 5.1).
// Quantities are decimal strings, never JSON numbers. A demand carries no rate (D-1).
import type { BadgeTone } from '../../../design-system/components';
import type { Role } from '../../../lib/auth-types';

/** D-1: 1..100 lines; header note ≤ 500; line note ≤ 200. D-6: reject / cancel reason 1–500. */
export const MAX_PURCHASE_DEMAND_LINES = 100;
export const MAX_PURCHASE_DEMAND_NOTE_CHARS = 500;
export const MAX_PURCHASE_DEMAND_LINE_NOTE_CHARS = 200;
export const PURCHASE_DEMAND_REASON_MAX = 500;

/** D-7: derived by the server, never stored. */
export const PURCHASE_DEMAND_STATUSES = ['OPEN', 'PARTLY_ORDERED', 'ORDERED', 'REJECTED', 'CLOSED', 'CANCELLED'] as const;
export type PurchaseDemandStatus = (typeof PURCHASE_DEMAND_STATUSES)[number];

export const PURCHASE_DEMAND_STATUS_LABELS: Record<PurchaseDemandStatus, string> = {
  OPEN: 'Open',
  PARTLY_ORDERED: 'Partly ordered',
  ORDERED: 'Ordered',
  REJECTED: 'Rejected',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
};

export const PURCHASE_DEMAND_STATUS_TONES: Record<PurchaseDemandStatus, BadgeTone> = {
  OPEN: 'info',
  PARTLY_ORDERED: 'warning',
  ORDERED: 'success',
  REJECTED: 'danger',
  CLOSED: 'neutral',
  CANCELLED: 'neutral',
};

export interface PurchaseDemandLineInput {
  item_id: string;
  /** Optional; the brand comes from the pack. Without it the quantity is in the item's base unit (D-2). */
  pack_variant_id?: string;
  quantity: string;
  note?: string;
}

export interface PurchaseDemandInput {
  location_id: string;
  /** Plain date "2026-12-21". */
  needed_by?: string;
  note?: string;
  lines: PurchaseDemandLineInput[];
}

export interface PurchaseDemandSummary {
  id: string;
  /** "DM-000031" */
  demand_number: string;
  created_at: string;
  created_by_name: string;
  created_role: Role;
  location_name: string;
  line_count: number;
  status: PurchaseDemandStatus;
  ordered_lines: number;
  rejected_lines: number;
  open_lines: number;
  po_numbers: string[];
}

/** `X-Purchase-Demand-Summary`. */
export interface PurchaseDemandCounts {
  open: number;
  partly_ordered: number;
}

export interface PurchaseDemandListQuery {
  /** One status, or several joined by commas. */
  status?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  limit?: number;
  cursor?: string;
}

/** `GET …/purchase-demands/item-levels` row (PKQ-146): base unit, no price. */
export interface PurchaseDemandItemLevels {
  item_id: string;
  base_uom: string;
  store_stock: string;
  reorder_qty: string | null;
  suggested_qty: string | null;
}

export interface PurchaseDemandRejection {
  quantity_base: string;
  reason: string;
  by_name: string | null;
  at: string;
}

export interface PurchaseDemandLink {
  po_id: string;
  po_number: string;
  po_status: string;
  quantity_base: string;
}

export interface PurchaseDemandLine {
  id: string;
  line_no: number;
  item: { id: string; item_code: string; item_name: string; base_uom: string };
  brand?: { id: string; name: string } | null;
  pack?: { id: string; pack_uom_name: string; conversion_factor: string; active?: boolean } | null;
  /** In packs with a pack, else in the base unit. */
  quantity: string;
  unit_label: string;
  quantity_base: string;
  note: string | null;
  ordered_base: string;
  rejected_base: string;
  open_base: string;
  /** The open remainder in the line's packs (with a pack). */
  open_packs?: string | null;
  rejections: PurchaseDemandRejection[];
  links: PurchaseDemandLink[];
  /** stock.view or purchase.demand.create (PKQ-146). Base unit. */
  levels?: { store_stock: string; reorder_qty: string | null; suggested_qty: string | null };
  /** po.view: the item's last supplier (prefill of "Make POs"). */
  last_supplier?: { id: string; name: string } | null;
  /** po.view: the item's last brand / pack (PO prefill of a pack-less line, D-4). */
  last_pack?: {
    brand_id: string;
    brand_name: string;
    pack_variant_id: string;
    pack_uom_name: string;
    conversion_factor: string;
    active: boolean;
  } | null;
  /** purchase.view: the last rate per pack of `last_pack`, an estimate for the PO. */
  last_rate?: string | null;
}

export interface PurchaseDemandView {
  id: string;
  demand_number: string;
  status: PurchaseDemandStatus;
  location: { id: string; name: string };
  needed_by: string | null;
  note: string | null;
  /** The writer's user id (own demand may be cancelled by its writer, O-12). */
  created_by?: string;
  created_by_name: string;
  created_role?: Role;
  created_at: string;
  cancel?: { reason: string; by_name?: string; at?: string } | null;
  lines: PurchaseDemandLine[];
}
