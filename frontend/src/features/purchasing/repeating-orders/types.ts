import type { PricePack, PriceWho } from '../price-list/types';

/* Mahir 4.4 Part C wire shapes (docs/engineering/mahir-4.4c-repeating-order-contract.md 4). Quantities, rates and
   estimates are decimal strings; `days` are ISO weekdays 1 = Pir … 7 = Itwar. */

export type RepeatPack = PricePack;
export type RepeatWho = PriceWho;

export const REPEAT_STATUSES = ['RUNNING', 'STOPPED', 'ALL'] as const;
export type RepeatStatus = (typeof REPEAT_STATUSES)[number];

export type TodayState = 'NOT_DUE' | 'OPEN' | 'CONFIRMED' | 'SKIPPED' | 'LAPSED' | 'BLOCKED';
export type BlockReason = 'SUPPLIER_INACTIVE' | 'NO_ACTIVE_LINE';
export type DraftState = 'OPEN' | 'CONFIRMED' | 'SKIPPED' | 'LAPSED';
export type RateSource = 'AGREED' | 'TYPED' | 'NONE';
export type SkipReason = 'ITEM_INACTIVE' | 'PACK_INACTIVE';

export interface RLine {
  line_no: number;
  item: { id: string; code: string; name: string };
  pack: RepeatPack;
  quantity: string;
  rate: string | null;
}

export interface RepeatToday {
  state: TodayState;
  block_reason: BlockReason | null;
  draft_id: string | null;
}

export interface RepeatOrder {
  id: string;
  supplier: { id: string; name: string; active: boolean };
  version_no: number;
  stopped: boolean;
  stop_reason: string | null;
  days: number[];
  lines: RLine[];
  /** Σ quantity × rate of the lines with a rate (the server's); null when no line has a rate. */
  estimate: string | null;
  today: RepeatToday;
  created: RepeatWho;
  changed: RepeatWho;
}

export interface RepeatVersion {
  version_no: number;
  stopped: boolean;
  days: number[];
  reason: string | null;
  lines: RLine[];
  created: RepeatWho;
}

export interface RepeatOrderDetail extends RepeatOrder {
  /** Newest first. */
  versions: RepeatVersion[];
}

export interface DLine extends RLine {
  rate_source: RateSource;
  skip_reason: SkipReason | null;
}

export interface RepeatDraft {
  id: string;
  repeat_order_id: string;
  supplier: { id: string; name: string; active: boolean };
  business_date: string;
  made_at: string;
  state: DraftState;
  /** Usable lines. */
  item_count: number;
  /** Null when no usable line has a rate. */
  estimate: string | null;
  decision: {
    decision: 'CONFIRMED' | 'SKIPPED';
    reason: string | null;
    purchase_order: { id: string; po_number: string } | null;
    by: RepeatWho;
  } | null;
  /** Only in `GET drafts/:id`. */
  lines?: DLine[];
}

export interface RepeatList {
  today: string;
  drafts: RepeatDraft[];
  orders: RepeatOrder[];
}

export interface OpenDraftCount {
  today: string;
  open: number;
}

export interface RepeatLineInput {
  pack_variant_id: string;
  quantity: string;
  rate?: string;
}

export interface RepeatOrderCreate {
  supplier_id: string;
  days: number[];
  lines: RepeatLineInput[];
}

export interface RepeatOrderChange {
  expected_version: number;
  days: number[];
  lines: RepeatLineInput[];
}

export const REPEAT_MAX_LINES = 100;
export const REPEAT_REASON_MAX = 500;
