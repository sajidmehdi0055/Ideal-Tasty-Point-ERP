/**
 * In-process per-key windows (pos-2-contract.md 4.4, security review MINOR 6),
 * shared by the department-screen refusal log and the KDS write limit. Both
 * maps are bounded: entries older than 10 minutes are dropped on each write
 * and at most 10 000 keys are kept (oldest first), so a flood cannot grow
 * memory. One process; a second API process keeps its own windows.
 */
const MAX_KEYS = 10_000;
const MAX_AGE_MS = 10 * 60_000;

/** Keeps a Map ordered by last write (re-inserted on update), pruned by age and capped. */
function touch<V extends { last: number }>(map: Map<string, V>, key: string, value: V, now: number): void {
  map.delete(key);
  map.set(key, value);
  for (const [oldKey, entry] of map) {
    if (map.size <= MAX_KEYS && now - entry.last < MAX_AGE_MS) break;
    map.delete(oldKey);
  }
}

/**
 * At most `limit` hits per key in any `windowMs` (sliding window). `hit`
 * answers false (and records nothing) when the key is over its limit.
 */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, { times: number[]; last: number }>();

  constructor(private readonly limit: number, private readonly windowMs: number, private readonly now: () => number = Date.now) {}

  hit(key: string): boolean {
    const at = this.now();
    const times = (this.hits.get(key)?.times ?? []).filter(time => at - time < this.windowMs);
    const allowed = times.length < this.limit;
    if (allowed) times.push(at);
    touch(this.hits, key, { times, last: at }, at);
    return allowed;
  }

  /**
   * Takes back the newest hit still in the window for `key` (Mahir 1.8 S-5: a try is reserved by `hit`
   * before the password work, so parallel tries cannot pass the limit together, and given back on success).
   */
  release(key: string): void {
    const at = this.now();
    const entry = this.hits.get(key);
    if (!entry) return;
    const times = entry.times.filter(time => at - time < this.windowMs);
    times.pop();
    if (times.length === 0) this.hits.delete(key);
    else this.hits.set(key, { times, last: entry.last });
  }

  get size(): number {
    return this.hits.size;
  }
}

/**
 * One log row per key per window: the first event of a window is written with
 * `count` = 1 + the events swallowed since the previous row; events inside the
 * window only increase the swallowed count. `take` answers the count to write,
 * or null when the event is swallowed.
 */
export class OncePerWindow {
  private readonly windows = new Map<string, { start: number; suppressed: number; last: number }>();

  constructor(private readonly windowMs: number, private readonly now: () => number = Date.now) {}

  take(key: string): number | null {
    const at = this.now();
    const entry = this.windows.get(key);
    if (entry && at - entry.start < this.windowMs) {
      touch(this.windows, key, { ...entry, suppressed: entry.suppressed + 1, last: at }, at);
      return null;
    }
    const count = 1 + (entry?.suppressed ?? 0);
    touch(this.windows, key, { start: at, suppressed: 0, last: at }, at);
    return count;
  }

  get size(): number {
    return this.windows.size;
  }
}
