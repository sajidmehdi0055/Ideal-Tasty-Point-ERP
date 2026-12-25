import type { Pool } from 'pg';
import type { SyncLog } from './heartbeat.js';

/** The copy counts as live while a heartbeat (every 10 s) arrived within this time. */
export const LIVE_SECONDS = 30;
/** After this long without the restaurant server the alarm goes to the phones that asked for it on the VPS. */
export const ALARM_SECONDS = 600;
/** The two clocks may differ by this much before it is reported (plan 3.6). */
export const CLOCK_WARNING_SECONDS = 120;

export interface CopyStatus {
  live: boolean;
  /** When the last change of the restaurant arrived here, by this server's clock; null before the first. */
  last_update_at: string | null;
  age_seconds: number | null;
  /** Restaurant clock minus this server's clock, only while it is off by more than CLOCK_WARNING_SECONDS. */
  clock_difference_seconds: number | null;
}

export type CopyAlarm = (state: 'LOST' | 'BACK', ageSeconds: number) => Promise<void>;

/**
 * How old the VPS's copy is (ADR-0028 D-02), read from the local sync_state row. The age is measured with this
 * server's own clock from the arrival of the last heartbeat, so a wrong clock in the restaurant cannot make an old
 * copy look fresh. `current()` never asks the database: every API answer carries it.
 */
export class CopyState {
  private receivedAt: Date | null = null;
  private writtenAt: Date | null = null;
  private lost = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly log: SyncLog,
    private readonly alarm: CopyAlarm = async () => undefined,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  current(): CopyStatus {
    if (!this.receivedAt) return { live: false, last_update_at: null, age_seconds: null, clock_difference_seconds: null };
    const age = Math.max(0, Math.floor((this.clock().getTime() - this.receivedAt.getTime()) / 1000));
    const difference = this.writtenAt ? Math.round((this.writtenAt.getTime() - this.receivedAt.getTime()) / 1000) : 0;
    return {
      live: age <= LIVE_SECONDS, last_update_at: this.receivedAt.toISOString(), age_seconds: age,
      clock_difference_seconds: Math.abs(difference) > CLOCK_WARNING_SECONDS ? difference : null,
    };
  }

  /** Reads the row and raises or clears the alarm. */
  async check(): Promise<void> {
    try {
      const row = (await this.pool.query<{ received_at: Date | null; written_at: Date | null }>('SELECT received_at, written_at FROM sync_state WHERE id = 1')).rows[0];
      this.receivedAt = row?.received_at ?? null;
      this.writtenAt = row?.written_at ?? null;
    } catch (error) {
      this.log.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'SYNC_STATE_UNREADABLE');
      return;
    }
    const { age_seconds: age, live } = this.current();
    if (age === null) return;
    if (!this.lost && age >= ALARM_SECONDS) {
      this.lost = true;
      this.log.warn({ ageSeconds: age }, 'SYNC_LOST');
      await this.alarm('LOST', age).catch(() => this.log.warn({}, 'SYNC_ALARM_NOT_SENT'));
    } else if (this.lost && live) {
      this.lost = false;
      this.log.info({}, 'SYNC_BACK');
      await this.alarm('BACK', age).catch(() => this.log.warn({}, 'SYNC_ALARM_NOT_SENT'));
    }
  }

  async start(everyMs = 5000): Promise<void> {
    await this.check();
    let busy = false;
    this.timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void this.check().finally(() => { busy = false; });
    }, everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
