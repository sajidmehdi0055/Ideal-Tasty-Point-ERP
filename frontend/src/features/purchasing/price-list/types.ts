/* Mahir 4.4 Part B wire shapes (docs/engineering/mahir-4.4b-price-list-contract.md 4). Rates are decimal strings. */

export const PRICE_VIEWS = ['TODAY', 'ALL', 'DIFFERENT'] as const;
export type PriceView = (typeof PRICE_VIEWS)[number];
export type PriceState = 'IN_FORCE' | 'UPCOMING' | 'OLD' | 'REPLACED';

export interface PricePack {
  id: string;
  brand: { id: string; name: string };
  uom_name: string;
  conversion_factor: string;
}

export interface PriceWho {
  name: string;
  role: string;
  at: string;
}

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
  /** Exclusive. */
  end_date: string | null;
  state: PriceState;
  /** TODAY view only. */
  upcoming: { rate: string | null; start_date: string } | null;
  last_bill: { rate: string; date: string } | null;
  /** Signed, last bill − agreed; null without a bill or for a STOP. */
  difference: string | null;
  note: string | null;
  created: PriceWho;
}

export interface PriceList {
  today: string;
  rows: PriceRow[];
}

export interface PriceFilters {
  view: PriceView;
  item_id?: string | undefined;
  supplier_id?: string | undefined;
}

export interface PriceHistory {
  supplier: { id: string; name: string; active: boolean };
  item: { id: string; code: string; name: string };
  pack: PricePack;
  current_version: number;
  in_force_today: { rate: string; start_date: string } | null;
  /** Newest version first. */
  versions: PriceRow[];
}

export interface InForceRates {
  date: string;
  rates: { pack_variant_id: string; rate: string; start_date: string }[];
}

export interface PriceInput {
  supplier_id: string;
  pack_variant_id: string;
  /** null = stop from `start_date`. */
  rate: string | null;
  start_date: string;
  expected_version: number;
  note?: string;
}

/** D-2: a rate starts at most this many days ahead. */
export const MAX_DAYS_AHEAD = 366;
export const PRICE_NOTE_MAX = 500;
/** `in-force`: 1–100 packs per call. */
export const IN_FORCE_MAX_PACKS = 100;
