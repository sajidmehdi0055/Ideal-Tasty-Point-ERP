import type { Pool } from 'pg';

/** How often the restaurant server writes the time the VPS measures the age of its copy by (ADR-0028). */
export const HEARTBEAT_MS = 10_000;

export interface SyncLog {
  info: (details: Record<string, unknown>, message: string) => void;
  warn: (details: Record<string, unknown>, message: string) => void;
}

export async function writeHeartbeat(pool: Pick<Pool, 'query'>): Promise<void> {
  await pool.query(
    'INSERT INTO sync_heartbeat (id, written_at) VALUES (1, clock_timestamp()) ON CONFLICT (id) DO UPDATE SET written_at = EXCLUDED.written_at',
  );
}

/** Writes the heartbeat until stopped. A failed write is logged once per outage; the ERP itself never waits for it. */
export function startHeartbeat(pool: Pick<Pool, 'query'>, log: SyncLog, everyMs = HEARTBEAT_MS): () => void {
  let failing = false;
  let busy = false;
  const beat = async () => {
    if (busy) return;
    busy = true;
    try {
      await writeHeartbeat(pool);
      failing = false;
    } catch (error) {
      if (!failing) log.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'SYNC_HEARTBEAT_FAILED');
      failing = true;
    } finally {
      busy = false;
    }
  };
  void beat();
  const timer = setInterval(() => { void beat(); }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
