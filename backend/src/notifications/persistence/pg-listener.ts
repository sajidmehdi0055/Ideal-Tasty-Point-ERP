import type { Notification as PgNotification, Pool, PoolClient } from 'pg';
import type { WorkerLog } from './notification-worker.js';

/**
 * One dedicated PostgreSQL connection per API process with LISTEN on the
 * notification channels (P1 notifications design 3.1). NOTIFY payloads carry
 * ids only, never content. When the connection drops, it reconnects with
 * back-off and calls `onReconnect`, so streams catch up and the worker drains
 * whatever it missed; polling covers the gap meanwhile.
 */
export class PgChannelListener {
  private client: PoolClient | null = null;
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
    let client: PoolClient | null = null;
    try {
      client = await this.pool.connect();
      client.on('notification', (message: PgNotification) => this.onNotify(message.channel, message.payload ?? ''));
      client.on('error', () => this.lost(client!));
      client.on('end', () => this.lost(client!));
      for (const channel of this.channels) await client.query(`LISTEN ${channel}`);
      this.client = client;
      this.failures = 0;
      if (isReconnect) this.onReconnect();
    } catch {
      if (client) client.release(true);
      this.scheduleReconnect();
    }
  }

  private lost(client: PoolClient): void {
    if (this.client !== client) return;
    this.client = null;
    try { client.release(true); } catch { /* already released */ }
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
    if (!this.client) return null;
    const result = await this.client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    return result.rows[0]?.pid ?? null;
  }

  get connected(): boolean {
    return this.client !== null;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const client = this.client;
    this.client = null;
    if (client) {
      try {
        await client.query('UNLISTEN *');
        client.release();
      } catch {
        client.release(true);
      }
    }
  }
}
