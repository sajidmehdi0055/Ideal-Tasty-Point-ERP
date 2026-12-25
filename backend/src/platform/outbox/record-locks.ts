/**
 * What the current transaction has locked and changed, for the live data
 * writer (design 4.1 step 0, 4.2, 4.3). Kept per connection and cleared at
 * every BEGIN and at the end of the transaction
 * (inventory/persistence/transaction.ts).
 *
 * - Document headers: the lock helpers of the repositories mark what they
 *   locked (or inserted: a new row is invisible to others until commit, which
 *   is as good as a lock); the writer refuses to bump anything not marked.
 * - Stock pairs (item + location): the pair advisory lock helpers mark the
 *   pairs they locked; every stock movement marks its pair as moved (in
 *   appendStockMovementAudit, the one call every movement writer makes). The
 *   writer builds one STOCK_POSITION per moved pair, after all movements, and
 *   refuses a moved pair that was not locked.
 * - Bulk mode (imports, design 4.3): changes are only collected per type and
 *   written as one BULK row per type at the end.
 */
export type LockedRecordType = 'TRANSFER' | 'REQUISITION' | 'COUNT' | 'POS_ORDER' | 'KDS_TICKET' | 'POS_RIDER' | 'KDS_SPARE' | 'WASTAGE';

export interface StockPair { itemId: string; locationId: string }

/** A stock pair of the kitchen level check (Mahir 6.9, 4a); `moved`: this transaction wrote a movement on it. */
export interface TouchedPair extends StockPair { branchId: string; moved: boolean }

interface TransactionState {
  records: Set<string>;
  pairs: Set<string>;
  moved: Map<string, { branchId: string; pair: StockPair }>;
  /** Mahir 6.9: every pair moved or only marked to check, kept until takeTouchedPairs (the writer does not empty it). */
  touched: Map<string, TouchedPair>;
  bulk: boolean;
  bulkTypes: Map<string, Set<string>>;
}

const states = new WeakMap<object, TransactionState>();

function stateOf(client: object): TransactionState {
  let state = states.get(client);
  if (!state) {
    state = { records: new Set(), pairs: new Set(), moved: new Map(), touched: new Map(), bulk: false, bulkTypes: new Map() };
    states.set(client, state);
  }
  return state;
}

const pairKey = (itemId: string, locationId: string) => `${itemId}:${locationId}`;

export function markRecordLocked(client: object, type: LockedRecordType, id: string): void {
  stateOf(client).records.add(`${type}:${id}`);
}

export function isRecordLocked(client: object, type: LockedRecordType, id: string): boolean {
  return states.get(client)?.records.has(`${type}:${id}`) ?? false;
}

export function markPairLocked(client: object, itemId: string, locationId: string): void {
  stateOf(client).pairs.add(pairKey(itemId, locationId));
}

export function isPairLocked(client: object, itemId: string, locationId: string): boolean {
  return states.get(client)?.pairs.has(pairKey(itemId, locationId)) ?? false;
}

/** A stock movement was written on this pair in this transaction. */
export function markPairMoved(client: object, branchId: string, itemId: string, locationId: string): void {
  const state = stateOf(client);
  const key = `${branchId}:${pairKey(itemId, locationId)}`;
  state.moved.set(key, { branchId, pair: { itemId, locationId } });
  state.touched.set(key, { branchId, itemId, locationId, moved: true });
}

/**
 * Mahir 6.9 (4a): the stock of this pair's kitchen may have changed without a movement on the pair (a transfer line
 * received as 0 ends its way between a kitchen and its freezer): only check its level.
 */
export function markPairToCheck(client: object, branchId: string, itemId: string, locationId: string): void {
  const { touched } = stateOf(client);
  const key = `${branchId}:${pairKey(itemId, locationId)}`;
  if (!touched.has(key)) touched.set(key, { branchId, itemId, locationId, moved: false });
}

/** Mahir 6.9: every pair moved or marked to check in this transaction; then forgotten. */
export function takeTouchedPairs(client: object): TouchedPair[] {
  const state = states.get(client);
  if (!state) return [];
  const pairs = [...state.touched.values()];
  state.touched.clear();
  return pairs;
}

/** The moved pairs of a branch not yet written, in lock order (item, then location); they are then forgotten. */
export function takeMovedPairs(client: object, branchId: string): StockPair[] {
  const state = states.get(client);
  if (!state) return [];
  const pairs: StockPair[] = [];
  for (const [key, entry] of state.moved) {
    if (entry.branchId !== branchId) continue;
    pairs.push(entry.pair);
    state.moved.delete(key);
  }
  return pairs.sort((a, b) => (a.itemId === b.itemId ? (a.locationId < b.locationId ? -1 : 1) : (a.itemId < b.itemId ? -1 : 1)));
}

/**
 * The moved pairs not yet written, per branch, without forgetting them (Mahir 4.1 stock-low check, which runs
 * right before the pairs are taken). Read-only.
 */
export function peekMovedPairs(client: object): { branchId: string; pair: StockPair }[] {
  const state = states.get(client);
  return state ? [...state.moved.values()].map(entry => ({ branchId: entry.branchId, pair: { ...entry.pair } })) : [];
}

/** Branches with moved pairs not yet written. */
export function branchesWithMovedPairs(client: object): string[] {
  const state = states.get(client);
  return state ? [...new Set([...state.moved.values()].map(entry => entry.branchId))] : [];
}

export function setBulkMode(client: object): void {
  stateOf(client).bulk = true;
}

export function isBulkMode(client: object): boolean {
  return states.get(client)?.bulk ?? false;
}

export function addBulkType(client: object, branchId: string, type: string): void {
  const state = stateOf(client);
  let types = state.bulkTypes.get(branchId);
  if (!types) {
    types = new Set();
    state.bulkTypes.set(branchId, types);
  }
  types.add(type);
}

/** Types touched per branch in bulk mode; then forgotten. */
export function takeBulkTypes(client: object): Map<string, string[]> {
  const state = states.get(client);
  const result = new Map<string, string[]>();
  if (!state) return result;
  for (const [branchId, types] of state.bulkTypes) result.set(branchId, [...types].sort());
  state.bulkTypes.clear();
  return result;
}

export function clearRecordLocks(client: object): void {
  states.delete(client);
}
