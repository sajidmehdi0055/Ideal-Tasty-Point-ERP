import { z } from 'zod';
import { AppError } from '../../errors.js';
import { plainText } from '../../platform/text/plain-text.js';
import { positiveDecimalSchema } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';

/**
 * Mahir parity slice 4.3, purchase demand (docs/engineering/mahir-4.3-purchase-demand-return-contract.md D-1..D-7,
 * 5.1): a store's list of what to buy (no rate). A Store Keeper (or Owner / Manager) writes it; an Owner or Manager
 * turns lines into purchase orders or rejects them with a reason (PKQ-140). Insert-only; the status is derived.
 * Quantities travel as decimal strings; every figure is NUMERIC in PostgreSQL.
 */

export const MAX_PURCHASE_DEMAND_LINES = 100;

export const purchaseDemandLineInputSchema = z.object({
  item_id: z.uuid(),
  /** Optional: with a pack the quantity is in packs (factor snapshot); without one, in the item's base unit. */
  pack_variant_id: z.uuid().optional(),
  quantity: positiveDecimalSchema('quantity'),
  // Mahir 4.7 PKQ-208 (mahir-4.7-closing-contract.md 8): the shared plain-text rule refuses hidden characters.
  note: plainText('Line note', 1, 200).optional(),
}).strict();

export const purchaseDemandInputSchema = z.object({
  location_id: z.uuid(),
  needed_by: dateParam.optional(),
  note: plainText('Note', 1, 500).optional(),
  lines: z.array(purchaseDemandLineInputSchema).min(1, 'A demand needs at least one line').max(MAX_PURCHASE_DEMAND_LINES),
}).strict();
export type PurchaseDemandInput = z.infer<typeof purchaseDemandInputSchema>;

export const demandReasonSchema = z.object({ reason: plainText('Reason', 1, 500) }).strict();
export const purchaseDemandIdSchema = z.uuid();

/** D-7 (derived, never stored). */
export const PURCHASE_DEMAND_STATUSES = ['OPEN', 'PARTLY_ORDERED', 'ORDERED', 'REJECTED', 'CLOSED', 'CANCELLED'] as const;
export type PurchaseDemandStatus = typeof PURCHASE_DEMAND_STATUSES[number];

export const purchaseDemandListQuerySchema = z.object({
  /** One status, or a comma list (the "Rejected / Closed" tab sends REJECTED,CLOSED). */
  status: z.string().transform(value => value.split(',').map(part => part.trim()))
    .pipe(z.array(z.enum(PURCHASE_DEMAND_STATUSES)).min(1).max(PURCHASE_DEMAND_STATUSES.length)).optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  /** DM number ("DM-000012", "12") or item name / code. */
  search: searchParam.optional(),
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(
  value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] },
);
export type PurchaseDemandListQuery = z.infer<typeof purchaseDemandListQuerySchema>;

/** O-1 (PKQ-146 confirmed): GET …/purchase-demands/item-levels?item_ids=a,b (at most 100 ids). */
export const demandItemLevelsQuerySchema = z.object({
  item_ids: z.string().transform(value => value.split(',').map(part => part.trim()))
    .pipe(z.array(z.uuid()).min(1).max(MAX_PURCHASE_DEMAND_LINES)),
}).strict();

export type InvalidDemandReason = 'DUPLICATE_ITEM' | 'ITEM_INACTIVE' | 'PACK_INACTIVE' | 'PACK_NOT_OF_ITEM' | 'LOCATION_NOT_STORE';

const MESSAGES: Record<InvalidDemandReason, string> = {
  DUPLICATE_ITEM: 'An item can be on a demand only once; combine the quantities into one line',
  ITEM_INACTIVE: 'An inactive item cannot be put on a demand',
  PACK_INACTIVE: 'An inactive pack cannot be chosen',
  PACK_NOT_OF_ITEM: 'The pack does not belong to this item',
  LOCATION_NOT_STORE: 'A purchase demand is written for a store (or a freezer of a store)',
};

export function invalidDemand(reason: InvalidDemandReason, details: Record<string, unknown> = {}): AppError {
  return new AppError(400, 'INVALID_DEMAND', MESSAGES[reason], { reason, ...details });
}

/** `DM-000123` (D-1). */
export function formatDemandNumber(demandNumber: string | number): string {
  return `DM-${String(demandNumber).padStart(6, '0')}`;
}

/** "DM-000012", "dm12", "000012" or "12" → 12; null for any other text. */
export function demandNumberOf(search: string): string | null {
  const match = /^(?:DM-?)?0*([0-9]{1,18})$/i.exec(search.trim());
  return match ? match[1]! : null;
}

/**
 * O-1 (PKQ-146, confirmed by the owner): who sees Stock abhi / Reorder level / Suggested on the
 * demand form and detail. Any one of these codes is enough. To show them only with a general stock view, keep
 * 'stock.view' alone here.
 */
export const DEMAND_LEVELS_PERMISSIONS: readonly string[] = Object.freeze(['stock.view', 'purchase.demand.create']);

export interface DemandLineLevels { store_stock: string; reorder_qty: string | null; suggested_qty: string | null }
export interface DemandItemLevels extends DemandLineLevels { item_id: string; base_uom: string }

export interface DemandLineLink { po_id: string; po_number: string; po_status: string; quantity_base: string }
export interface DemandLineRejection { quantity_base: string; reason: string; by_name: string | null; at: string }

export interface PurchaseDemandLineView {
  id: string;
  line_no: number;
  item: { id: string; item_code: string; item_name: string; base_uom: string };
  brand: { id: string; name: string } | null;
  pack: { id: string; pack_uom_name: string; conversion_factor: string; active: boolean } | null;
  quantity: string;
  /** The pack unit's name, or the item's base unit. */
  unit_label: string;
  conversion_factor: string;
  quantity_base: string;
  note: string | null;
  ordered_base: string;
  rejected_base: string;
  open_base: string;
  /** open_base in the line's packs (rounded to 6 decimals); null without a pack. */
  open_packs: string | null;
  rejections: DemandLineRejection[];
  links: DemandLineLink[];
  /** DEMAND_LEVELS_PERMISSIONS (O-1). */
  levels?: DemandLineLevels;
  /** po.view: the item's last supplier (only when active, D-4) and its last pack, for the PO prefill. */
  last_supplier?: { id: string; name: string } | null;
  last_pack?: { brand_id: string; brand_name: string; pack_variant_id: string; pack_uom_name: string; conversion_factor: string; active: boolean } | null;
  /** purchase.view: the last purchase rate per pack of last_pack. */
  last_rate?: string | null;
}

export interface PurchaseDemandView {
  id: string;
  demand_number: string;
  status: PurchaseDemandStatus;
  location: { id: string; name: string };
  needed_by: string | null;
  note: string | null;
  created_by: string;
  created_by_name: string | null;
  created_role: string;
  created_at: string;
  cancel: { reason: string; by_name: string | null; at: string } | null;
  lines: PurchaseDemandLineView[];
}

export interface PurchaseDemandRow {
  id: string;
  demand_number: string;
  created_at: string;
  created_by_name: string | null;
  created_role: string;
  location_name: string;
  needed_by: string | null;
  line_count: number;
  status: PurchaseDemandStatus;
  ordered_lines: number;
  rejected_lines: number;
  open_lines: number;
  po_numbers: string[];
}

export const PURCHASE_DEMAND_SUMMARY_HEADER = 'x-purchase-demand-summary';
/** `X-Purchase-Demand-Summary`: the branch's demands now OPEN and PARTLY_ORDERED (O-15: the open count). */
export interface PurchaseDemandSummary { open: number; partly_ordered: number }
