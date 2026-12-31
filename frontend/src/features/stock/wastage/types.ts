import type { RateSource } from '../components/RateNotes';
import type { OrderType } from '../../pos/order-types';

/**
 * Mahir 5.5 shapes: docs/engineering/mahir-5.5-wastage-contract.md section 4,
 * copied with `export` added and the contract's loose fields typed. A shape
 * change needs the Master (contract).
 */
type Qty = string;     // decimal string, up to 6 decimals
type Money = string;   // 2 decimals
export interface Person { id: string; name: string; role: string }

export type WastageKind = 'RAW' | 'WIP' | 'FOOD';
export type Reason = 'SPOILED' | 'DROPPED' | 'EXPIRED' | 'BURNT' | 'OTHER';
export type WastageStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface WastageCreate {
  kind: WastageKind; location_id?: string; item_id?: string /* RAW, WIP */; pack_variant_id?: string | null; menu_item_size_id?: string /* FOOD */;
  order_type?: OrderType /* FOOD, default DINE_IN */; quantity: Qty /* FOOD whole 1 … 1000; else > 0 … 100000 */; reason: Reason; note?: string /* 1 … 200; OTHER: required */;
}

export interface WastageRow {
  source: 'ENTRY' | 'SPARE'; id: string; wastage_number: string | null; kind: WastageKind | null; status: WastageStatus | 'SPARE';
  at: string; business_date: string; location: { id: string; name: string } | null; department_name: string | null;
  item: { id: string; code: string; name: string; name_ur: string | null; base_uom: string } | null;
  size: { id: string; item_name: string; size_name: string } | null; order_type: OrderType | null; quantity: Qty; pack_label: string | null;
  quantity_base: Qty | null; reason: Reason | null; note: string | null;
  spare_reason: string | null; order_number: number | null /* SPARE */; recorded_by: Person | null; decided_by: Person | null; decided_at: string | null;
  decision_note: string | null;
  can_decide: boolean; value?: Money | null; value_is_estimate?: boolean /* purchase.view; never for SPARE */;
  /** Live rows carry it; list rows may (ADR-0021). */
  live_version?: string;
}

export interface WastageLine {
  line_no: number; item: { id: string; code: string; name: string; base_uom: string }; quantity_base: Qty;
  stock_now?: Qty /* PENDING, stock.view */; rate?: Money | null; rate_source?: RateSource | null; cost?: Money | null;
  covered_by_count: { count_number: string } | null;
}

export interface WastageDetail extends WastageRow {
  recipe: { version_id: string; version_no: number } | null; unpriced_lines?: number;
  lines: WastageLine[];
}

export interface WastagePreview {
  recipe: { version_id: string; version_no: number } | null;
  lines: { item: { id: string; code: string; name: string; base_uom: string }; quantity_base: Qty; stock_now?: Qty; rate?: Money | null; cost?: Money | null }[];
  total?: Money | null; unpriced_lines?: number;
}

export interface WastageSummary { date: string; entries_today: number; pending_count: number; top_reason_week: Reason | null; value_today?: Money /* purchase.view */ }

/** List filters (`GET /api/inventory/wastage`, export): status absent = "Sab" with spare rows. */
export interface WastageFilters {
  status?: WastageStatus | undefined; kind?: WastageKind | undefined; location_id?: string | undefined; reason?: Reason | undefined;
  date_from?: string | undefined; date_to?: string | undefined;
}

export interface WastagePreviewQuery {
  kind: WastageKind; location_id?: string | undefined; item_id?: string | undefined; pack_variant_id?: string | undefined;
  menu_item_size_id?: string | undefined; order_type?: OrderType | undefined; quantity: Qty;
}

/** `POST /api/inventory/wastage/:id/decision` body. */
export interface WastageDecision { decision: 'APPROVE' | 'REJECT'; note?: string }
