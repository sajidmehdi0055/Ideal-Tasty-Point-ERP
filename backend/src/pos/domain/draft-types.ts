import { AppError } from '../../errors.js';
import type { Money, OrderType } from './order-types.js';

/**
 * Mahir parity slice 1.6, Hold / Draft orders (docs/engineering/mahir-1.6-hold-drafts-contract.md 5.4). A held order
 * is not an order: it has no number, token, ticket, bill, stock or report. Names and prices inside it are what the
 * Counter showed at hold, informational only (D-13); the Counter rebuilds the cart at today's prices (D-8).
 */

/** EXPIRED is never stored: an OPEN draft whose business day is CLOSED reads as EXPIRED (D-4). */
export type DraftStatus = 'OPEN' | 'RESUMED' | 'DISCARDED' | 'EXPIRED';
/** The end states a caller may ask for (5.3). */
export type DraftEnd = 'RESUMED' | 'DISCARDED';

export interface DraftAddon { addon_id: string; name: string; unit_price: Money }

/** The 1.2 HistoryOrderLine shape without line_id / parent_line_id (5.1): deal parts follow their deal. */
export interface DraftLine {
  line_kind: 'ITEM' | 'DEAL' | 'DEAL_PART';
  menu_item_id: string;
  /** Null only on a DEAL. */
  menu_item_size_id: string | null;
  /** A DEAL_PART's part, else null. */
  deal_part_id: string | null;
  item_name: string;
  size_name: string | null;
  quantity: number;
  unit_price: Money;
  addons: DraftAddon[];
  instruction: string | null;
}

/** The hold body without pos_counter_id, every field present (null when not given), plus the version `v`. */
export interface DraftSnapshot {
  v: 1;
  order_type: OrderType;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  delivery_address_id: string | null;
  delivery_address: string | null;
  delivery_area_id: string | null;
  pos_table_id: string | null;
  waiter_id: string | null;
  covers: number | null;
  order_reference: string | null;
  kitchen_remark: string | null;
  bill_remark: string | null;
  lines: DraftLine[];
}

export interface PosDraft {
  id: string;
  pos_counter_id: string;
  counter_name: string;
  status: DraftStatus;
  created_by_name: string;
  created_at: string;
  /** For EXPIRED: the day's closer and close time. */
  ended_by_name: string | null;
  ended_at: string | null;
  snapshot: DraftSnapshot;
}

/** At most 20 open held orders per counter (R-139 (a), D-5). */
export const DRAFT_LIMIT = 20;

/** Unknown, malformed or another branch's held order (5.3). */
export const draftNotFound = () => new AppError(404, 'POS_DRAFT_NOT_FOUND', 'Held order not found');

/** The snapshot CHECK of migration 202612270010: at most 256 KB as PostgreSQL writes the jsonb out. */
export const MAX_DRAFT_SNAPSHOT_BYTES = 262144;

/** A held cart over that size (5.1): 400 before the insert, never the CHECK's 500. */
export const draftTooLarge = (bytes: number) => new AppError(400, 'DRAFT_TOO_LARGE',
  `This held order is too large to keep (${bytes} bytes, at most ${MAX_DRAFT_SNAPSHOT_BYTES}); send it or shorten it`,
  { bytes, limit: MAX_DRAFT_SNAPSHOT_BYTES });

/**
 * The bytes of the snapshot as jsonb::text (octet_length in the CHECK): JSON with ", " and ": " separators. Strings
 * escape as JSON.stringify does; key order and duplicates do not change the length.
 */
export function snapshotTextBytes(value: unknown): number {
  if (Array.isArray(value)) {
    return 2 + value.reduce<number>((sum, item) => sum + snapshotTextBytes(item), 0) + 2 * Math.max(value.length - 1, 0);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    return 2 + entries.reduce((sum, [key, item]) => sum + Buffer.byteLength(JSON.stringify(key)) + 2 + snapshotTextBytes(item), 0)
      + 2 * Math.max(entries.length - 1, 0);
  }
  return Buffer.byteLength(JSON.stringify(value));
}
