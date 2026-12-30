import { fieldOf } from '../../platform/pg-errors.js';
import { AppError } from '../../errors.js';
import type { PendingDay, PostingAnswer, PostingRun } from '../domain/counter.js';

/**
 * Mahir 10.3 (docs/engineering/mahir-10.3-counter-entries-contract.md 2, "Worker"): posts the closed business days that have
 * no entry yet. The database posts (acc_post_counter_day), each day in a transaction of its own; this only asks, oldest
 * day first. Nothing about a failed try is stored: the next run asks for every pending day again.
 */
export interface PostingStore {
  /** The branches that have an opening entry. */
  postingBranches(): Promise<string[]>;
  pendingDays(branchId: string): Promise<PendingDay[]>;
  /** One day, one transaction. NOT_SETTLED is asked again for up to `waitMs`, or until `stopped`. */
  postDay(branchId: string, dayId: string, waitMs: number, stopped: () => boolean): Promise<PostingAnswer>;
}
export interface PostingLog { error(details: Record<string, unknown>, message: string): void }

/** How long a day waits for older write transactions to end, before the next run takes it. */
export const SETTLE_WAIT_MS = 3000;
export const POSTING_PAUSE_MS = 60_000;

/** What may be logged of an error: its code, never the database's text. */
const errorCode = (error: unknown): string =>
  error instanceof AppError ? error.code : fieldOf(error, 'code') ?? (error instanceof Error ? error.name : 'UnknownError');

export class CounterPosting {
  private ending = false;
  constructor(private readonly store: PostingStore, private readonly log: PostingLog) {}

  /** No further day is begun; the day in progress commits or rolls back. */
  stop(): void {
    this.ending = true;
  }

  /** Every pending day of the branch, once. `readOnly`: this database is a copy and nothing was written. */
  async runBranch(branchId: string): Promise<PostingRun & { readOnly: boolean }> {
    const result = { posted: 0, nothing: 0, busy: false, readOnly: false };
    let waitMs = SETTLE_WAIT_MS;
    for (const day of await this.store.pendingDays(branchId)) {
      if (this.ending) break;
      if (day.reason !== 'WAITING') continue;
      let answer: PostingAnswer;
      try {
        answer = await this.store.postDay(branchId, day.day_id, waitMs, () => this.ending);
      } catch (error) {
        this.log.error({ branchId, dayId: day.day_id, errorCode: errorCode(error) }, 'ACCOUNTS_DAY_NOT_POSTED');
        continue;
      }
      if (answer === 'BUSY') result.busy = true;
      if (answer === 'READ_ONLY_COPY') result.readOnly = true;
      if (result.busy || result.readOnly) break;
      if (answer === 'POSTED') result.posted += 1;
      if (answer === 'NOTHING_TO_POST') result.nothing += 1;
      // The same long transaction would hold up every following day: they are asked once, without waiting again.
      waitMs = answer === 'NOT_SETTLED' ? 0 : SETTLE_WAIT_MS;
    }
    const pending = (await this.store.pendingDays(branchId)).map(({ day_id, business_date, reason }) => ({ day_id, business_date, reason }));
    return { ...result, pending };
  }

  async runAll(): Promise<void> {
    for (const branchId of await this.store.postingBranches()) {
      if (this.ending) return;
      try {
        await this.runBranch(branchId);
      } catch (error) {
        this.log.error({ branchId, errorCode: errorCode(error) }, 'ACCOUNTS_POSTING_FAILED');
      }
    }
  }

  failed(error: unknown): void {
    this.log.error({ errorCode: errorCode(error) }, 'ACCOUNTS_POSTING_FAILED');
  }
}

/** Runs the posting in an API process: at start, then `pauseMs` after each run ends. */
export class CounterPostingWorker {
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> | null = null;
  private running = false;

  constructor(private readonly posting: CounterPosting, private readonly pauseMs = POSTING_PAUSE_MS) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.run();
  }

  private run(): void {
    this.current = this.posting.runAll().catch(error => this.posting.failed(error)).finally(() => {
      this.current = null;
      if (!this.running) return;
      this.timer = setTimeout(() => this.run(), this.pauseMs);
      this.timer.unref();
    });
  }

  /** Resolves when the day in progress (if any) has been committed or rolled back. */
  async stop(): Promise<void> {
    this.running = false;
    this.posting.stop();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.current;
  }
}
