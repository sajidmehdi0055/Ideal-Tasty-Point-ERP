import { SlidingWindowLimiter } from '../../http/session-rate-limit.js';

/**
 * In-memory upload limits (pur-1-contract.md 7.3 step 1; review MAJOR-3,
 * re-check N-1): the per-user hourly rate (every request that reaches it
 * counts, refused files too), and the in-flight slots, server-wide and per
 * user. A slot is taken once and released exactly once (`release` is
 * idempotent per ticket). One process; a second API process keeps its own.
 */
export type LimitRefusal = { reason: 'RATE' | 'BUSY'; retryAfterSeconds: number };

export interface UploadTicket { release(): void }

export class UploadLimits {
  private readonly hourly: SlidingWindowLimiter;
  private inFlight = 0;
  private readonly perUser = new Map<string, number>();

  constructor(
    ratePerHour: number,
    private readonly maxConcurrent: number,
    private readonly maxPerUser: number,
    now: () => number = Date.now,
  ) {
    this.hourly = new SlidingWindowLimiter(ratePerHour, 3_600_000, now);
  }

  /** A ticket, or the refusal (429 PHOTO_RATE_LIMITED with Retry-After). */
  acquire(userId: string): UploadTicket | LimitRefusal {
    if (!this.hourly.hit(userId)) return { reason: 'RATE', retryAfterSeconds: 60 };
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

  /** In-flight counts (tests 12c, health). */
  get state(): { inFlight: number; users: number } {
    return { inFlight: this.inFlight, users: this.perUser.size };
  }
}
