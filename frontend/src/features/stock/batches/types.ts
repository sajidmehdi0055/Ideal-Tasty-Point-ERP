/**
 * PRD-0 shapes: docs/engineering/rcp-1-prd-0-contract.md 8.2, copied byte for
 * byte (only `export` added), plus the `GET /api/inventory/batch-items` row of
 * 8.8. A shape change needs the Master (contract 14).
 */
type Qty = string;            // decimal string, up to 6 decimals

// Batches (PRD-0)
export interface BatchRow {
  id: string; batch_number: string; kind: 'BATCH' | 'REVERSAL';
  location: { id: string; name: string };
  item: { id: string; code: string; name: string; base_uom: string };
  pack_variant_id: string | null; pack_label: string | null;
  quantity: Qty; quantity_base: Qty;
  note: string | null; reason: string | null;
  reversal_of: { id: string; batch_number: string } | null;
  reversed_by: { id: string; batch_number: string; at: string; by_name: string } | null;   // BATCH rows
  recorded_by: { id: string; name: string; role: string }; created_at: string; business_date: string;
  can_reverse: boolean;            // for this caller now (7.3)
}
export interface BatchBody { location_id?: string; item_id: string; pack_variant_id?: string | null; quantity: Qty; note?: string }
export interface ReverseBody { reason: string }

/** `GET /api/inventory/batch-items` row (8.8): active WIP items, recently recorded at that kitchen first. */
export interface BatchItem { item_id: string; code: string; name: string; base_uom: string; packs: { id: string; label: string; conversion_factor: string }[]; last_used_at: string | null }
