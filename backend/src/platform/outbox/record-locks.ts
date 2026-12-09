/**
 * Which document headers the current transaction has locked (live data
 * design 4.1 step 0). The lock helpers of the repositories mark what they
 * locked (or inserted: a new row is invisible to others until commit, which is
 * as good as a lock); the data-change writer refuses to bump anything not
 * marked. Kept per connection and cleared at every BEGIN and at the end of
 * the transaction (inventory/persistence/transaction.ts).
 */
export type LockedRecordType = 'TRANSFER' | 'REQUISITION' | 'COUNT';

const held = new WeakMap<object, Set<string>>();

export function markRecordLocked(client: object, type: LockedRecordType, id: string): void {
  let set = held.get(client);
  if (!set) {
    set = new Set();
    held.set(client, set);
  }
  set.add(`${type}:${id}`);
}

export function isRecordLocked(client: object, type: LockedRecordType, id: string): boolean {
  return held.get(client)?.has(`${type}:${id}`) ?? false;
}

export function clearRecordLocks(client: object): void {
  held.delete(client);
}
