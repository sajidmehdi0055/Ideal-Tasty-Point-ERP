import type { ActionEntry } from './row-view.js';
import { ACCOUNT_ENTRIES, CUSTOMER_ENTRIES } from './map-customers.js';
import { MENU_ENTRIES } from './map-menu.js';
import { ORDER_ENTRIES } from './map-orders.js';
import { PURCHASE_ENTRIES } from './map-purchases.js';
import { STOCK_ENTRIES } from './map-stock.js';
import { USER_ENTRIES } from './map-users.js';

/**
 * Mahir 11.1 (contract 5.2): what may leave the server, by `entity_type` + `action` of an audit row. Only a field
 * named here is ever sent, as display text of its own kind; a key that is not named is dropped. A later slice that
 * writes a new entity or action adds its entry here (tests/integration/mahir-11.1-activity-postgres.test.ts compares
 * this list with what the database accepts).
 */
export const FIELD_MAP: ReadonlyMap<string, ActionEntry> = new Map(
  Object.entries({
    ...ORDER_ENTRIES, ...MENU_ENTRIES, ...STOCK_ENTRIES, ...PURCHASE_ENTRIES, ...CUSTOMER_ENTRIES, ...ACCOUNT_ENTRIES, ...USER_ENTRIES,
  }),
);

/** An action the map does not know: a general sentence and no field. */
const UNKNOWN: ActionEntry = { text: () => 'ne ek kaam kiya', fields: [] };
/** Two modules write an entity named ITEM: the menu's, and Inventory's stock item. */
export const mapKey = (row: { source: string; entity_type: string; action: string }) =>
  `${row.source === 'inventory_audit' ? 'STOCK_ITEM' : row.entity_type} ${row.action}`;
export const entryOf = (row: { source: string; entity_type: string; action: string }): ActionEntry => FIELD_MAP.get(mapKey(row)) ?? UNKNOWN;
