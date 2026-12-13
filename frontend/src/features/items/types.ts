/**
 * Mirrors backend/src/inventory/domain/item.ts and the API contract in
 * backend/README.md. `base_uom` is resolved through the UOM Master
 * (S-02, merged to main) on the backend; on this contract it is still a
 * string field. Do not add fields the backend does not accept.
 */
export const PRIMARY_ITEM_TYPES = [
  'RAW_MATERIAL',
  'WIP_SEMI_FINISHED',
  'FINISHED_SELLING_PRODUCT',
  'DIRECT_PURCHASE_SALE',
] as const;

export type PrimaryItemType = (typeof PRIMARY_ITEM_TYPES)[number];

export const PRIMARY_ITEM_TYPE_LABELS: Record<PrimaryItemType, string> = {
  RAW_MATERIAL: 'Raw material',
  WIP_SEMI_FINISHED: 'WIP / semi-finished',
  FINISHED_SELLING_PRODUCT: 'Finished selling product',
  DIRECT_PURCHASE_SALE: 'Direct purchase & sale',
};

/** The approved non-branded sentinel value (ADR-0003). */
export const GENERIC_BRAND = 'Generic / No Brand';

export interface ItemInput {
  item_name: string;
  primary_item_type: PrimaryItemType;
  base_uom: string;
  brand: string;
  /**
   * ADR-0019 D-01 "Needs approval before sending to a kitchen" (default No).
   * Sent only by a user with item.edit; left out otherwise.
   */
  needs_kitchen_approval?: boolean;
  /**
   * PUR-1 (pur-1-contract 9.4; owner PKQ-78 / O-2): the item's optional Urdu
   * name, shown to the purchaser. Trimmed, 1–120 characters, POS text rules;
   * null clears it. Sent only when it changes; absent from older servers.
   */
  name_ur?: string | null;
}

/** ADR-0019 D-01: on-screen label and the owner's Urdu wording (help text). */
export const KITCHEN_APPROVAL_LABEL = 'Needs approval before sending to a kitchen';
export const KITCHEN_APPROVAL_HELP_URDU = 'Kitchen ko bhejne ke liye manzoori chahiye';

/** RCP-1 12.7 (owner PKQ-72, 2026-12-13): shown when the tick is set on a WIP / semi-finished item. */
export const WIP_APPROVAL_WARNING_URDU =
  'Tayyar cheez par yeh nishaan na lagayen — Upper Kitchen is ka batch nahi likh sake ga (sirf Owner / Manager).';
export const WIP_APPROVAL_WARNING =
  'Do not mark prepared items — the Upper Kitchen could no longer record their batches; only an Owner / Manager could.';

export interface Item extends ItemInput {
  id: string;
  item_code: string;
  branch_id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}
