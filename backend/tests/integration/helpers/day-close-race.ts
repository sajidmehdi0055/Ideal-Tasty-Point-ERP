import type { createHarness } from './pos2-harness.js';
import { sleep } from './pos2-harness.js';
import { CSV_COLUMNS } from '../../../src/pos/domain/report-csv.js';

type Harness = ReturnType<typeof createHarness>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The live cursor: a write that has a live change draws it last, after every row it writes. */
export const CURSOR = `SELECT 1 FROM data_change_cursor WHERE branch_id = 'branch-main' FOR UPDATE`;

/**
 * Two really open transactions around a day close (PKQ-356, PKQ-359): a gate (a lock of the schema owner's own connection)
 * holds one request at a known statement; the waits are read from PostgreSQL (pg_blocking_pids), never guessed from a pause.
 */
export function dayCloseRace(h: Harness) {
  /** The day report and its CSV, without the clock of the answer itself. */
  async function answers(id: string): Promise<{ report: Json; csv: string }> {
    const texts: string[] = [];
    for (const section of Object.keys(CSV_COLUMNS)) texts.push((await h.ok('Manager', 'GET', `/api/pos/reports/day.csv?day_id=${id}&section=${section}`)).body);
    return { report: { ...(await h.ok('Manager', 'GET', `/api/pos/reports/day?day_id=${id}`)).json(), server_time: null }, csv: texts.join('\n') };
  }
  /** The backend that waits for `pid`, or null when `until` settles first. */
  async function waiterOf(pid: number, until: Promise<unknown> = new Promise(() => undefined)): Promise<number | null> {
    let settled = false;
    void until.then(() => { settled = true; }, () => { settled = true; });
    for (let i = 0; i < 4000 && !settled; i += 1) {
      const found = (await h.admin.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) ORDER BY pid LIMIT 1', [pid])).rows[0];
      if (found) return found.pid as number;
      await sleep(3);
    }
    if (!settled) throw new Error(`nobody waits for ${pid}`);
    return null;
  }
  const gates = new Set<() => Promise<void>>();
  /** A lock of the schema owner: the request that needs it stops there. */
  async function gate(sql: string, params: unknown[] = []) {
    const client = await h.admin.connect();
    await client.query('BEGIN');
    await client.query(sql, params);
    const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const open = async () => {
      if (!gates.delete(open)) return;
      await client.query('COMMIT');
      client.release();
    };
    gates.add(open);
    return { pid, open };
  }
  /** After each test: a failed one must not leave its gate shut for the next. */
  const openGates = async () => { for (const open of [...gates]) await open(); };
  /** Every deadlock PostgreSQL reports to the runtime role: withRetriedTransaction would hide it by running the work again. */
  const deadlocks = { count: 0 };
  h.runtime.on('connect', client => {
    const query = client.query.bind(client) as (...args: unknown[]) => unknown;
    (client as unknown as { query: typeof query }).query = (...args) => {
      const result = query(...args);
      if (result instanceof Promise) result.catch((error: { code?: string }) => { if (error.code === '40P01') deadlocks.count += 1; });
      return result;
    };
  });
  return { answers, waiterOf, gate, openGates, deadlocks };
}
