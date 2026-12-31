import type { Notification as PgNotification, Pool } from 'pg';
import { holdClient, type HeldClient } from '../../platform/db/held-client.js';
import type { WorkerLog } from './notification-worker.js';

/**
 * One dedicated PostgreSQL connection per API process with LISTEN on the
 * notification channels (P1 notifications design 3.1). NOTIFY payloads carry
 * ids only, never content. When the connection drops, it reconnects with
 * back-off and calls `onReconnect`, so streams catch up and the worker drains
 * whatever it missed; polling covers the gap meanwhile.
 */
export class PgChannelListener {
  private held: HeldClient | null = null;
  private stopped = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private failures = 0;

  constructor(
    private readonly pool: Pool,
    private readonly channels: readonly string[],
    private readonly onNotify: (channel: string, payload: string) => void,
    private readonly onReconnect: () => void,
    private readonly log: WorkerLog,
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect(false);
  }

  private async connect(isReconnect: boolean): Promise<void> {
    if (this.stopped) return;
    let held: HeldClient | null = null;
    try {
      held = await holdClient(this.pool, () => this.lost());
      held.client.on('notification', this.notified);
      for (const channel of this.channels) await held.client.query(`LISTEN ${channel}`);
      // Lost right after the last LISTEN was answered (no statement fails any more), or stopped meanwhile.
      if (held.lost) throw held.lost;
      if (this.stopped) {
        this.giveBack(held, true);
        return;
      }
    } catch {
      if (held) this.giveBack(held, true);
      this.scheduleReconnect();
      return;
    }
    this.held = held;
    this.failures = 0;
    if (isReconnect) this.onReconnect();
  }

  private readonly notified = (message: PgNotification) => this.onNotify(message.channel, message.payload ?? '');

  private giveBack(held: HeldClient, broken: boolean): void {
    held.client.off('notification', this.notified);
    held.release(broken);
  }

  /** The LISTEN connection was lost; while it is still being set up (`held` not set) connect() sees that itself. */
  private lost(): void {
    const held = this.held;
    if (!held) return;
    this.held = null;
    this.giveBack(held, true);
    if (!this.stopped) {
      this.log.warn({ channels: this.channels }, 'NOTIFICATION_LISTENER_LOST');
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retryTimer) return;
    this.failures += 1;
    const delay = Math.min(1000 * 2 ** (this.failures - 1), 30_000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect(true);
    }, delay);
    this.retryTimer.unref();
  }

  /** The backend pid of the LISTEN connection (tests end it to prove the reconnect). */
  async backendPid(): Promise<number | null> {
    if (!this.held) return null;
    const result = await this.held.client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    return result.rows[0]?.pid ?? null;
  }

  get connected(): boolean {
    return this.held !== null;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const held = this.held;
    this.held = null;
    if (held) {
      let broken = false;
      try {
        await held.client.query('UNLISTEN *');
      } catch {
        broken = true;
      }
      this.giveBack(held, broken);
    }
  }
}
