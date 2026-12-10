/**
 * Per-IP limits on POST /api/notifications/push-actions (design 4.4 step 0),
 * checked BEFORE any database work, so a refused request never looks a token
 * up (and never uses one). In-process fixed windows in a Map, swept every
 * minute and capped at 10 000 IPs (when full, the oldest unblocked
 * addresses are dropped); no dependency. Per process: with N
 * processes an IP gets N times the budget, acceptable because a token is
 * 256 random bits.
 */
const MINUTE = 60_000;
const TEN_MINUTES = 10 * MINUTE;
const MAX_IPS = 10_000;

interface Entry { minuteStart: number; requests: number; invalidStart: number; invalid: number; blockedUntil: number }

export class PushActionLimiter {
  private readonly entries = new Map<string, Entry>();
  private lastSweep = 0;

  constructor(private readonly perMinute: number, private readonly invalidPer10Minutes: number, private readonly clock: () => number = Date.now,
    private readonly maxIps = MAX_IPS) {}

  /** Counts one request; returns the seconds to wait when it is over a limit, else null. */
  check(ip: string): number | null {
    const now = this.clock();
    this.sweep(now);
    let entry = this.entries.get(ip);
    if (!entry) {
      // Full: make room by dropping the oldest addresses (insertion order), keeping any that are blocked right now,
      // so a flood of new addresses never locks real phones out and never frees a blocked one.
      if (this.entries.size >= this.maxIps) this.evict(now);
      entry = { minuteStart: now, requests: 0, invalidStart: now, invalid: 0, blockedUntil: 0 };
      this.entries.set(ip, entry);
    }
    if (entry.blockedUntil > now) return Math.ceil((entry.blockedUntil - now) / 1000);
    if (now - entry.minuteStart >= MINUTE) {
      entry.minuteStart = now;
      entry.requests = 0;
    }
    entry.requests += 1;
    if (entry.requests > this.perMinute) return Math.max(1, Math.ceil((entry.minuteStart + MINUTE - now) / 1000));
    return null;
  }

  /** An answer ACTION_TOKEN_INVALID for this IP: after the limit in 10 minutes the IP is refused for 10 minutes. */
  invalid(ip: string): void {
    const now = this.clock();
    const entry = this.entries.get(ip);
    if (!entry) return;
    if (now - entry.invalidStart >= TEN_MINUTES) {
      entry.invalidStart = now;
      entry.invalid = 0;
    }
    entry.invalid += 1;
    if (entry.invalid >= this.invalidPer10Minutes) entry.blockedUntil = now + TEN_MINUTES;
  }

  private evict(now: number): void {
    let toDrop = Math.max(1, Math.ceil(this.maxIps / 10));
    for (const [ip, entry] of this.entries) {
      if (toDrop === 0) break;
      if (entry.blockedUntil > now) continue;
      this.entries.delete(ip);
      toDrop -= 1;
    }
    // Every entry blocked (not reachable in practice): drop the oldest anyway rather than grow without limit.
    if (this.entries.size >= this.maxIps) this.entries.delete(this.entries.keys().next().value as string);
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < MINUTE) return;
    this.lastSweep = now;
    for (const [ip, entry] of this.entries) {
      if (entry.blockedUntil <= now && now - entry.minuteStart >= MINUTE && now - entry.invalidStart >= TEN_MINUTES) this.entries.delete(ip);
    }
  }
}
