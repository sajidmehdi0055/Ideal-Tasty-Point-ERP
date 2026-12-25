/**
 * Mahir 4.6 shapes: docs/engineering/mahir-4.6-adjustment-contract.md section 5,
 * as backend/src/inventory/domain/stock-adjustment.ts answers them, with
 * `export` added. A shape change needs the Master (contract).
 */
type Qty = string;     // decimal string, up to 6 decimals
type Money = string;   // 2 decimals
export interface Person { id: string; name: string; role: string }

export type Direction = 'DOWN' | 'UP';
export type ReasonDirection = Direction | 'BOTH';
/** Derived by the server: no decision = PENDING, approved = POSTED, else REJECTED. */
export type AdjustmentStatus = 'PENDING' | 'POSTED' | 'REJECTED';

export interface AdjustmentReason {
  id: string; name: string; direction: ReasonDirection; note_required: boolean; active: boolean; sort_order: number;
  /** One of the 13 starting reasons (PKQ-190). */
  seeded: boolean;
  /** "Kitni dafa": the number of lines that use it; rename / direction / note rule only while 0. */
  used_count: number;
  /** False for a reason that can never be closed ("Doosri wajah"); absent = it can (the server refuses otherwise, 409). */
  can_close?: boolean;
}
export interface ReasonCreate { name: string; direction: ReasonDirection; note_required?: boolean }
export interface ReasonPatch { name?: string; direction?: ReasonDirection; note_required?: boolean; active?: boolean; sort_order?: number }

export interface AdjustmentLineInput { item_id: string; pack_variant_id?: string; direction: Direction; quantity: Qty; reason_id: string; note?: string }
export interface AdjustmentCreate { location_id: string; lines: AdjustmentLineInput[] /* 1 … 100 */ }

export interface AdjustmentLine {
  line_no: number; item: { id: string; code: string; name: string };
  /** The unit the quantity was written in: the pack's label, or the base unit code. */
  unit: string; base_unit: string; direction: Direction; quantity: Qty; quantity_base: Qty; reason: { id: string; name: string }; note: string | null;
  /** `item.cost.view` only. Null = no cost. `value_estimated` = today's cost, not stored (waiting / rejected). */
  value?: Money | null; value_estimated?: boolean;
  /** `stock.view` only; a posted line. */
  balance_after?: Qty | null;
  /** `stock.view` only; `GET /:id` of a PENDING document: the balance now and after this line (lines of one item add up in line order). */
  stock_now?: Qty | null; stock_after?: Qty | null;
}

export interface AdjustmentDocument {
  id: string; number: string /* ADJ-000001 */; status: AdjustmentStatus; location: { id: string; name: string }; created_at: string; business_date: string;
  created_by: Person; decision: { decided_by: Person; decided_at: string; reason: string | null } | null;
  /** The caller may approve or reject it now (the server's answer; D-4). */
  can_decide: boolean; lines: AdjustmentLine[];
  /** `item.cost.view` only. */
  total_down?: Money | null; total_up?: Money | null;
}

/**
 * `GET /lines`: one line with its document, or an old free-text ledger row
 * (`document: null`, `reason: null`, its text in `reason_text`; D-8 "Purani entry").
 */
export interface AdjustmentLineRow extends Omit<AdjustmentLine, 'reason' | 'line_no' | 'stock_now' | 'stock_after'> {
  id: string; document: { id: string; number: string; status: AdjustmentStatus; line_no: number } | null; at: string; business_date: string; location: { id: string; name: string };
  reason: { id: string; name: string } | null; reason_text: string | null;
}

export interface MonthSide { lines: number; value?: Money | null }
export interface ReasonSummaryRow {
  reason_id: string | null /* null = old free-text rows */; name: string; direction: Direction; lines: number;
  quantity_by_unit: { unit: string; quantity: Qty }[]; value?: Money | null; previous_month_value?: Money | null;
}
/** `month` and `pending_count`: this month, whatever the filters; `by_reason`: posted lines of date_from … date_to (default this month). */
export interface AdjustmentSummary { pending_count: number; month: { down: MonthSide; up: MonthSide }; by_reason: ReasonSummaryRow[] }

/** List filters (`GET /`, `/lines`, `/export.csv`). */
export interface AdjustmentFilters {
  status?: AdjustmentStatus | undefined; location_id?: string | undefined; reason_id?: string | undefined; item_id?: string | undefined;
  date_from?: string | undefined; date_to?: string | undefined;
}
export type AdjustmentView = 'documents' | 'lines' | 'reasons';
