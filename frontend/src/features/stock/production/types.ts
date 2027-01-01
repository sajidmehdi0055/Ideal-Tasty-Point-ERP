/**
 * Mahir 5.4 Production shapes: docs/engineering/mahir-5.4-production-contract.md 4
 * (PKQ-110, PKQ-121, PKQ-122). Where the contract names a field without its
 * shape, the PRD-0 shape is kept (rcp-1-prd-0-contract.md 8.2): `location`,
 * `reversal_of`, `reversed_by`, `recorded_by`, and a pack `{ id, label,
 * conversion_factor }` as the old `batch-items` row. A shape change needs the Master.
 */
import type { ShelfLifeUnit } from '../../items/shelf-life';
import type { RateSource } from '../components/RateNotes';

export type Qty = string; // decimal string, up to 6 decimals
export type Money = string; // 2 decimals

export type ProductionMode = 'RECIPE' | 'MANUAL';
export type ProductionStatus = 'DRAFT' | 'FINALIZED' | 'CANCELLED';
/** List filter: REVERSED = finalized and taken back. */
export type ProductionFilterStatus = ProductionStatus | 'REVERSED';

export interface Person { id: string; name: string; role: string }
export interface PackOption { id: string; label: string; conversion_factor: Qty }
export interface ProductionItemRef { id: string; code: string; name: string; name_ur: string | null; base_uom: string }

export interface LineInput { item_id: string; pack_variant_id?: string | null; quantity: Qty; recipe_line_no?: number }
export interface OutputInput { item_id: string; pack_variant_id?: string | null; quantity?: Qty | null; share_pct?: string }

export interface CreateBody {
  location_id?: string;
  mode: ProductionMode;
  recipe_version_id?: string;
  make_quantity?: Qty;
  outputs: OutputInput[];
  note?: string;
  lines: LineInput[];
  finalize?: boolean;
}
export interface EditBody { revision: number; make_quantity?: Qty; outputs: OutputInput[]; note?: string | null; lines: LineInput[] }

/** `GET /api/inventory/production-items` row. */
export interface ProductionItem {
  item_id: string;
  code: string;
  name: string;
  name_ur: string | null;
  base_uom: string;
  packs: PackOption[];
  recipe: { version_id: string; output_quantity: Qty } | null;
  recent_make: Qty[];
}

export interface PlanLine {
  recipe_line_no: number;
  item: { id: string; code: string; name: string; base_uom: string; is_wip: boolean };
  planned_quantity_base: Qty;
  packs: PackOption[];
  stock_now?: Qty; // stock.view
  rate?: Money | null; // purchase.view
  line_cost?: Money | null; // purchase.view
}
/** `GET /api/inventory/production-plan`. */
export interface ProductionPlan { version_id: string; output_quantity: Qty; scale: Qty; extra_cost?: Money; lines: PlanLine[] }

export interface OutputRow {
  output_no: number; // 1 = header
  item: ProductionItemRef;
  quantity: Qty | null;
  quantity_base: Qty | null;
  pack_label: string | null;
  share_pct: string | null;
}

export interface ProductionRow {
  id: string;
  batch_number: string;
  kind: 'BATCH' | 'REVERSAL';
  mode: ProductionMode | null; // null = PRD-0 batch
  status: ProductionStatus;
  location: { id: string; name: string };
  item: ProductionItemRef; // = output 1
  make_quantity_base: Qty | null;
  quantity: Qty | null;
  quantity_base: Qty | null;
  pack_label: string | null;
  outputs: OutputRow[];
  revision: number;
  note: string | null;
  reason: string | null;
  reversal_of: { id: string; batch_number: string } | null;
  reversed_by: { id: string; batch_number: string; at: string; by_name: string } | null;
  recorded_by: Person;
  finalized_by: Person | null;
  created_at: string;
  finalized_at: string | null;
  business_date: string;
  can_edit: boolean;
  can_finalize: boolean;
  can_reverse: boolean;
  total_cost?: Money | null; // purchase.view
}

export interface DetailOutput extends OutputRow {
  pack_variant_id: string | null;
  stock_now?: Qty; // drafts, stock.view
  cost?: Money | null; // purchase.view
  unit_cost?: Money | null; // purchase.view
  /** Mahir 5.6 (mahir-5.6-expiry-label-contract.md 4): the item's shelf life now; absent from older servers. */
  shelf_life?: { value: number; unit: ShelfLifeUnit } | null;
  /** Made at + shelf life (ISO timestamp, computed by the server); null unless a FINALIZED BATCH and the item has a shelf life. */
  use_before?: string | null;
}

export interface DetailLine {
  line_no: number;
  item: { id: string; code: string; name: string; base_uom: string; is_wip?: boolean };
  recipe_line_no: number | null;
  planned_quantity_base: Qty | null;
  pack_variant_id: string | null;
  pack_label: string | null;
  quantity: Qty;
  quantity_base: Qty;
  stock_now?: Qty; // drafts, stock.view
  rate?: Money | null;
  rate_source?: RateSource | null;
  cost?: Money | null;
}

export interface ProductionDetail extends Omit<ProductionRow, 'outputs'> {
  recipe: { version_id: string; version_no: number; output_quantity: Qty; scale: Qty } | null;
  outputs: DetailOutput[];
  lines: DetailLine[];
  /** Mahir 5.6: `finalized_at` ?? `created_at` (PRD-0 rows). Absent from older servers. */
  made_at?: string;
  costs?: { input_cost: Money; extra_cost: Money; total_cost: Money | null; unpriced_lines: number } | null;
}

export interface ProductionQuery {
  status?: ProductionFilterStatus | undefined;
  location_id?: string | undefined;
  item_id?: string | undefined;
  date_from?: string | undefined;
  date_to?: string | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}

/** `GET / PATCH /api/inventory/settings` (Mahir 5.6 contract 4; no row = defaults, label OFF). */
export interface InventorySettings {
  expiry_label_enabled: boolean;
  updated_at: string | null;
  updated_by: { id: string; name: string } | null;
}

export interface ReverseBody { reason: string }
