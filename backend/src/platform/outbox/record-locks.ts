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
 * - Purchaser live rows (PUR-1, pur-1-contract.md 10.3): queued per
 *   connection with queuePurchaserChange (a later entry for the same key
 *   replaces an earlier one) and written by flushPendingLiveChanges right
 *   before COMMIT, so their seqs are drawn after every other write.
 *   PUR-2 (pur-2-contract.md 10.3) adds the PURCHASER_ACCOUNT row (marked
 *   after the account row lock) and the PURCHASER_MATCH row (marked after the
 *   PO line's advisory lock).
 */
export type LockedRecordType = 'TRANSFER' | 'REQUISITION' | 'COUNT' | 'POS_ORDER' | 'KDS_TICKET' | 'POS_RIDER' | 'PURCHASE_ORDER' | 'PURCHASER_PURCHASE'
  | 'PURCHASER_ACCOUNT' | 'PURCHASER_MATCH'
  | 'KDS_SPARE';

/**
 * A queued PURCHASER_PO row (Inventory PO transactions) or PURCHASER_PURCHASE,
 * PURCHASER_ACCOUNT, PURCHASER_MATCH row (Purchaser transactions).
 */
export type PurchaserChange =
  | { kind: 'order'; poId: string; userId: string; fields: Record<string, unknown> }
  | { kind: 'purchase'; id: string; fields: Record<string, unknown> }
  | { kind: 'account'; purchaserId: string; fields: Record<string, unknown> }
  | { kind: 'match'; poLineId: string; fields: Record<string, unknown> };

export interface StockPair { itemId: string; locationId: string }

interface TransactionState {
  records: Set<string>;
  pairs: Set<string>;
  moved: Map<string, { branchId: string; pair: StockPair }>;
  bulk: boolean;
  bulkTypes: Map<string, Set<string>>;
  /** Per branch, keyed `order:<po>:<user>` / `purchase:<id>` / `account:<user>` / `match:<po line>`, in first-queued order. */
  purchaser: Map<string, Map<string, PurchaserChange>>;
}

const states = new WeakMap<object, TransactionState>();

function stateOf(client: object): TransactionState {
  let state = states.get(client);
  if (!state) {
    state = { records: new Set(), pairs: new Set(), moved: new Map(), bulk: false, bulkTypes: new Map(), purchaser: new Map() };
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
  stateOf(client).moved.set(`${branchId}:${pairKey(itemId, locationId)}`, { branchId, pair: { itemId, locationId } });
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

/**
 * PUR-1 (10.3): queue a purchaser live row; written at commit by
 * flushPendingLiveChanges. A later entry for the same key replaces an earlier one.
 */
export function queuePurchaserChange(client: object, branchId: string, change: PurchaserChange): void {
  const state = stateOf(client);
  let branch = state.purchaser.get(branchId);
  if (!branch) {
    branch = new Map();
    state.purchaser.set(branchId, branch);
  }
  const key = change.kind === 'order' ? `order:${change.poId}:${change.userId}`
    : change.kind === 'purchase' ? `purchase:${change.id}`
      : change.kind === 'account' ? `account:${change.purchaserId}` : `match:${change.poLineId}`;
  branch.delete(key);
  branch.set(key, change);
}

/** The queued purchaser rows per branch; then forgotten. */
export function takePurchaserChanges(client: object): Map<string, PurchaserChange[]> {
  const state = states.get(client);
  const result = new Map<string, PurchaserChange[]>();
  if (!state) return result;
  for (const [branchId, changes] of state.purchaser) result.set(branchId, [...changes.values()]);
  state.purchaser.clear();
  return result;
}

export function clearRecordLocks(client: object): void {
  states.delete(client);
}
