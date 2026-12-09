import type { LiveEvent } from '../../lib/live';

/**
 * A STOCK_POSITION change (live data design 4.2, 5.3; only for `stock.view`):
 * the pair's balance after the whole transaction and its highest ledger
 * number, which is also its version.
 */
export interface StockPosition {
  item_id: string;
  location_id: string;
  quantity: string;
  ledger_seq: string;
  live_version: string;
}

export const pairKey = (itemId: string, locationId: string) => `${itemId}:${locationId}`;

export function positionOf(event: LiveEvent): StockPosition | null {
  const fields = event.fields as Partial<StockPosition>;
  if (typeof fields.item_id !== 'string' || typeof fields.location_id !== 'string' || typeof fields.quantity !== 'string') return null;
  return {
    item_id: fields.item_id, location_id: fields.location_id, quantity: fields.quantity,
    ledger_seq: fields.ledger_seq ?? event.version, live_version: event.version,
  };
}

/** Below zero (the minus list's rule, `quantity < 0`), read from the decimal string. */
export function isBelowZero(quantity: string): boolean {
  return /^-\d*\.?\d*[1-9]/.test(quantity.trim());
}
