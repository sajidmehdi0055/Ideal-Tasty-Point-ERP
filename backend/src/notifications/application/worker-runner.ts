/**
 * Schedules the notification worker inside an API process (P1 notifications
 * design 5.3): drains the outbox at once when `wake()` is called (a NOTIFY
 * 'outbox' from a committed business change), and polls every `pollMs` in
 * case a NOTIFY was lost. One drain at a time per process; several processes
 * are safe because each event is claimed with SKIP LOCKED.
 */
export interface EventProcessor { processOne(): Promise<boolean> }

export interface RunnerLog { error: (details: Record<string, unknown>, message: string) => void }

export class NotificationWorkerRunner {
  private draining: Promise<void> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly processor: EventProcessor, private readonly log: RunnerLog, private readonly pollMs = 5000) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => this.wake(), this.pollMs);
    this.timer.unref();
    this.wake();
  }

  /** True between start() and stop() (health check, ADR-0022 local server). */
  get isRunning(): boolean {
    return this.running;
  }

  /** Drains now (or right after the drain in progress). */
  wake(): void {
    if (!this.running) return;
    if (this.draining) {
      this.again = true;
      return;
    }
    this.draining = this.drain().finally(() => {
      this.draining = null;
      if (this.again && this.running) {
        this.again = false;
        this.wake();
      }
    });
  }

  private async drain(): Promise<void> {
    try {
      while (this.running && await this.processor.processOne()) { /* one event per transaction */ }
    } catch (error) {
      this.log.error({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'NOTIFICATION_WORKER_FAILED');
    }
  }

  /** Resolves when the drain in progress (if any) has finished. */
  async idle(): Promise<void> {
    while (this.draining) await this.draining;
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.idle();
  }
}
