import { z } from 'zod';
import { idSchema, positiveDecimalSchema } from '../../platform/validation/schemas.js';
import { sentenceOf } from './supplier-ledger.js';
import type { PricePack, PriceWho } from './supplier-price.js';

/**
 * Mahir parity slice 4.4 Part C, repeating order ("kacha order", docs/engineering/mahir-4.4c-repeating-order-contract.md
 * 2, 4): request schemas and answer shapes. Whether a draft is due, its rate per line and every estimate come from the
 * database (migration 202612310410; persistence/pg-repeat-order-repository.ts); nothing here multiplies or compares rates.
 */

export const MAX_REPEAT_ORDER_LINES = 100;
export const REPEAT_ORDER_STATUSES = ['RUNNING', 'STOPPED', 'ALL'] as const;
export const DRAFT_STATES = ['OPEN', 'CONFIRMED', 'SKIPPED', 'LAPSED'] as const;
export type DraftState = typeof DRAFT_STATES[number];
export type TodayState = 'NOT_DUE' | DraftState | 'BLOCKED';
export type BlockReason = 'SUPPLIER_INACTIVE' | 'NO_ACTIVE_LINE';
export type RateSource = 'AGREED' | 'TYPED' | 'NONE';
export type LineSkipReason = 'ITEM_INACTIVE' | 'PACK_INACTIVE';

/* ---------- days: ISO weekdays 1 = Pir … 7 = Itwar; days_mask bit (day − 1) ---------- */

const daysSchema = z.array(z.number().int().min(1).max(7)).min(1).max(7)
  .refine(days => days.every((day, i) => i === 0 || day > days[i - 1]!), 'days must be sorted and unique');
export const daysToMask = (days: readonly number[]): number => days.reduce((mask, day) => mask | (1 << (day - 1)), 0);
export const maskToDays = (mask: number): number[] => [1, 2, 3, 4, 5, 6, 7].filter(day => (mask & (1 << (day - 1))) !== 0);

/* ---------- requests (4) ---------- */

const lineSchema = z.object({
  pack_variant_id: idSchema,
  quantity: positiveDecimalSchema('quantity'),
  rate: positiveDecimalSchema('rate').optional(),
}).strict();
const linesSchema = z.array(lineSchema).min(1).max(MAX_REPEAT_ORDER_LINES).superRefine((lines, ctx) => {
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    if (seen.has(line.pack_variant_id)) ctx.addIssue({ code: 'custom', path: [i, 'pack_variant_id'], message: 'Each pack may appear only once' });
    seen.add(line.pack_variant_id);
  });
});
const expectedVersion = z.number().int().min(1).max(2147483646);

export const repeatOrderCreateSchema = z.object({ supplier_id: idSchema, days: daysSchema, lines: linesSchema }).strict();
export const repeatOrderChangeSchema = z.object({ expected_version: expectedVersion, days: daysSchema, lines: linesSchema }).strict();
export const repeatOrderStopSchema = z.object({ expected_version: expectedVersion, reason: sentenceOf('reason').optional() }).strict();
export const repeatDraftSkipSchema = z.object({ reason: sentenceOf('reason').optional() }).strict();
export const repeatOrderListQuerySchema = z.object({ status: z.enum(REPEAT_ORDER_STATUSES).default('RUNNING') }).strict();
export type RepeatOrderCreate = z.infer<typeof repeatOrderCreateSchema>;
export type RepeatOrderChange = z.infer<typeof repeatOrderChangeSchema>;
export type RepeatOrderStop = z.infer<typeof repeatOrderStopSchema>;
export type RepeatDraftSkip = z.infer<typeof repeatDraftSkipSchema>;
export type RepeatOrderLineInput = RepeatOrderCreate['lines'][number];
export type RepeatOrderStatus = typeof REPEAT_ORDER_STATUSES[number];

/* ---------- answers (4) ---------- */

export interface RepeatSupplier { id: string; name: string; active: boolean }
export interface RLine { line_no: number; item: { id: string; code: string; name: string }; pack: PricePack; quantity: string; rate: string | null }
export interface DLine extends RLine { rate_source: RateSource; skip_reason: LineSkipReason | null }
export interface Today { state: TodayState; block_reason: BlockReason | null; draft_id: string | null }
export interface ROrder {
  id: string;
  supplier: RepeatSupplier;
  version_no: number;
  stopped: boolean;
  stop_reason: string | null;
  days: number[];
  lines: RLine[];
  /** Σ quantity × typed rate of the lines with a rate (PostgreSQL); null when no line has a rate. */
  estimate: string | null;
  today: Today;
  created: PriceWho;
  changed: PriceWho;
}
export interface ROrderVersion { version_no: number; stopped: boolean; days: number[]; reason: string | null; lines: RLine[]; created: PriceWho }
export interface ROrderDetail extends ROrder { versions: ROrderVersion[] }
export interface DraftDecision {
  decision: 'CONFIRMED' | 'SKIPPED';
  reason: string | null;
  purchase_order: { id: string; po_number: string } | null;
  by: PriceWho;
}
export interface Draft {
  id: string;
  repeat_order_id: string;
  supplier: RepeatSupplier;
  business_date: string;
  made_at: string;
  state: DraftState;
  /** Lines whose item and pack are active. */
  item_count: number;
  /** Σ quantity × rate of the usable lines with a rate (PostgreSQL); null when none has one. */
  estimate: string | null;
  decision: DraftDecision | null;
  lines?: DLine[];
}
export interface RepeatOrderBoard { today: string; drafts: Draft[]; orders: ROrder[] }
export interface OpenDraftCount { today: string; open: number }
