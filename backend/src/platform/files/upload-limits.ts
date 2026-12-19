import { SlidingWindowLimiter } from '../../http/session-rate-limit.js';

/**
 * In-memory upload limits, restored from the removed Purchaser module (git 3fc8ae6^,
 * purchaser/application/upload-limits.ts; Mahir 4.2 bill files, contract 5.4, 5.5)
 * (first written for pur-1-contract.md 7.3 step 1; review MAJOR-3,
 * re-check N-1): the per-user hourly rate (every request that reaches it
 * counts, refused files too), and the in-flight slots, server-wide and per
 * user. A slot is taken once and released exactly once (`release` is
 * idempotent per ticket). One process; a second API process keeps its own.
 * The same in-flight slots, without the hourly rate, cap serving (21, build
 * review Security MINOR-1).
 */
export type LimitRefusal = { reason: 'RATE' | 'BUSY'; retryAfterSeconds: number };

export interface UploadTicket { release(): void }

/** Server-wide and per-user in-flight slots (no rate). */
export class InFlightSlots {
  private inFlight = 0;
  private readonly perUser = new Map<string, number>();

  constructor(private readonly maxConcurrent: number, private readonly maxPerUser: number) {}

  /** A ticket, or the refusal (the caller's 429 with Retry-After 1). */
  acquire(userId: string): UploadTicket | LimitRefusal {
    const mine = this.perUser.get(userId) ?? 0;
    if (this.inFlight >= this.maxConcurrent || mine >= this.maxPerUser) return { reason: 'BUSY', retryAfterSeconds: 1 };
    this.inFlight += 1;
    this.perUser.set(userId, mine + 1);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.inFlight -= 1;
        const left = (this.perUser.get(userId) ?? 1) - 1;
        if (left <= 0) this.perUser.delete(userId);
        else this.perUser.set(userId, left);
      },
    };
  }

  /** In-flight counts (tests, health; never a user id). */
  get state(): { inFlight: number; users: number } {
    return { inFlight: this.inFlight, users: this.perUser.size };
  }
}

export class UploadLimits {
  private readonly hourly: SlidingWindowLimiter;
  private readonly slots: InFlightSlots;

  constructor(
    ratePerHour: number,
    maxConcurrent: number,
    maxPerUser: number,
    now: () => number = Date.now,
  ) {
    this.hourly = new SlidingWindowLimiter(ratePerHour, 3_600_000, now);
    this.slots = new InFlightSlots(maxConcurrent, maxPerUser);
  }

  /** A ticket, or the refusal (the caller's 429 with Retry-After). */
  acquire(userId: string): UploadTicket | LimitRefusal {
    if (!this.hourly.hit(userId)) return { reason: 'RATE', retryAfterSeconds: 60 };
    return this.slots.acquire(userId);
  }

  /** In-flight counts (tests 12c, health). */
  get state(): { inFlight: number; users: number } {
    return this.slots.state;
  }
}
