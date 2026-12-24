import { z } from 'zod';
import { AppError } from '../../errors.js';
import { num, text, type Cell } from '../../platform/text/csv.js';
import { idSchema, positiveDecimalSchema } from '../../platform/validation/schemas.js';
import { dateParam } from './paging.js';
import { sentenceOf } from './supplier-ledger.js';

/**
 * Mahir parity slice 4.4 Part B, supplier price list (docs/engineering/mahir-4.4b-price-list-contract.md 2, 4): request
 * schemas, answer shapes and the CSV file. Which rate is in force when, and every difference, come from the view
 * supplier_price_period (persistence/pg-supplier-price-repository.ts); nothing here compares or subtracts rates.
 */

export const PRICE_VIEWS = ['TODAY', 'ALL', 'DIFFERENT'] as const;
export type PriceView = typeof PRICE_VIEWS[number];
export const PRICE_STATES = ['IN_FORCE', 'UPCOMING', 'OLD', 'REPLACED'] as const;
export type PriceState = typeof PRICE_STATES[number];
/** At most this many packs in one in-force lookup (one PO or bill). */
export const IN_FORCE_MAX_PACKS = 100;

/* ---------- requests (4) ---------- */

export const supplierPriceListQuerySchema = z.object({
  view: z.enum(PRICE_VIEWS).default('TODAY'),
  item_id: idSchema.optional(),
  supplier_id: idSchema.optional(),
}).strict();
export type SupplierPriceListQuery = z.infer<typeof supplierPriceListQuerySchema>;

export const supplierPriceKeySchema = z.object({ supplier_id: idSchema, pack_variant_id: idSchema }).strict();
export type SupplierPriceKey = z.infer<typeof supplierPriceKeySchema>;

export const supplierPriceInForceQuerySchema = z.object({
  supplier_id: idSchema,
  /** `a,b,…`: 1 … 100 pack ids, repeats counted once. */
  pack_variant_id: z.string().transform(value => value.split(',').map(part => part.trim()))
    .pipe(z.array(idSchema).min(1).max(IN_FORCE_MAX_PACKS)).transform(ids => [...new Set(ids)]),
  date: dateParam.optional(),
}).strict();
export type SupplierPriceInForceQuery = z.infer<typeof supplierPriceInForceQuerySchema>;

export const supplierPriceInputSchema = z.object({
  supplier_id: idSchema,
  pack_variant_id: idSchema,
  /** Per pack; null = stop from start_date (D-3). */
  rate: positiveDecimalSchema('rate').nullable(),
  start_date: dateParam,
  /** 0 = the first version of the key; else the version the screen showed (D-1). */
  expected_version: z.number().int().min(0).max(2147483646),
  note: sentenceOf('note').optional(),
}).strict();
export type SupplierPriceInput = z.infer<typeof supplierPriceInputSchema>;

export type InvalidPriceReason = 'DATE_IN_PAST' | 'DATE_TOO_FAR';
const INVALID_PRICE: Record<InvalidPriceReason, string> = {
  DATE_IN_PAST: 'The start date cannot be before today',
  DATE_TOO_FAR: 'The start date is at most a year (366 days) ahead',
};
export function invalidPrice(reason: InvalidPriceReason): AppError {
  return new AppError(400, 'INVALID_SUPPLIER_PRICE', INVALID_PRICE[reason], { reason });
}

/* ---------- answers (4) ---------- */

export interface PricePack { id: string; brand: { id: string; name: string }; uom_name: string; conversion_factor: string }
export interface PriceWho { name: string | null; role: string; at: string }
export interface PriceRow {
  id: string;
  supplier: { id: string; name: string; active: boolean };
  item: { id: string; code: string; name: string };
  pack: PricePack;
  version_no: number;
  current_version: number;
  kind: 'RATE' | 'STOP';
  rate: string | null;
  start_date: string;
  /** Exclusive; null = open. */
  end_date: string | null;
  state: PriceState;
  /** TODAY view only: the version that follows a rate in force today. */
  upcoming: { rate: string | null; start_date: string } | null;
  /** D-5: the newest purchase record of supplier + pack within the row's own period. */
  last_bill: { rate: string; date: string } | null;
  /** last_bill.rate − rate (signed); null without a bill or for a stop. */
  difference: string | null;
  note: string | null;
  created: PriceWho;
}
export interface PriceList { today: string; rows: PriceRow[] }
export interface PriceHistory {
  supplier: PriceRow['supplier'];
  item: PriceRow['item'];
  pack: PricePack;
  current_version: number;
  in_force_today: { rate: string; start_date: string } | null;
  versions: PriceRow[];
}
export interface InForceRates { date: string; rates: { pack_variant_id: string; rate: string; start_date: string }[] }

/* ---------- CSV (4: the columns of the board + state) ---------- */

export const PRICE_CSV_COLUMNS = [
  'Item code', 'Item', 'Supplier', 'Brand', 'Pack', 'Pack size', 'Agreed rate', 'From', 'Last bill date', 'Last bill rate', 'Difference', 'State',
  'Version', 'Note',
] as const;
const STATE_LABEL: Readonly<Record<PriceState, string>> = { IN_FORCE: 'In force', UPCOMING: 'Upcoming', OLD: 'Old', REPLACED: 'Replaced' };
export function priceCells(row: PriceRow): Cell[] {
  return [
    text(row.item.code), text(row.item.name), text(row.supplier.name), text(row.pack.brand.name), text(row.pack.uom_name), num(row.pack.conversion_factor),
    row.kind === 'STOP' ? text('Stopped') : num(row.rate), text(row.start_date), text(row.last_bill?.date), num(row.last_bill?.rate), num(row.difference),
    text(STATE_LABEL[row.state]), num(row.version_no), text(row.note),
  ];
}
