import { addDays, subtractMoney } from '../../../src/pos/domain/sales-report.js';
import type { createHarness } from './pos2-harness.js';
import { key, type pos3 } from './pos3-fixtures.js';
import type { Json } from './sales-days.js';

/** Mahir 10.3: the books of the main branch over business days made through the POS API. */
export function accountsDays(h: ReturnType<typeof createHarness>, f: ReturnType<typeof pos3>, day: (index: number) => string) {
  const API = '/api/accounts';
  const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() })).json() as Json;
  const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json() as Json;
  const tried = async (who: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, idempotencyKey = key()) => {
    const response = await h.call(who, method, `${API}${url}`, body, method === 'POST' ? { 'idempotency-key': idempotencyKey } : {});
    return { status: response.statusCode, error: response.json().error as string | undefined, body: response.json() as Json };
  };
  const rows = async (sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows as Json[];
  /** The schema owner past the guards, in a transaction that `keep` commits or else rolls back. */
  async function asOwner<T>(work: (q: (sql: string, params?: unknown[]) => Promise<Json[]>) => Promise<T>, keep = true): Promise<T> {
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      const result = await work(async (sql, params = []) => (await client.query(sql, params)).rows as Json[]);
      await client.query(keep ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  const accountId = async (code: string, branch = 'branch-main') => (await rows('SELECT id FROM acc_account WHERE branch_id = $1 AND code = $2', [branch, code]))[0]!.id as string;

  /** Every shift is counted as expected, less `short`; then the day closes, riders out confirmed. */
  async function closeDay(id: string, cashiers: string[], short: Record<string, number> = {}): Promise<void> {
    for (const row of await rows(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [id])) {
      await h.ok('Owner', 'POST', `/api/pos/orders/${row.id}/done`, { confirm_not_ready: true }, 200);
    }
    for (const who of cashiers) await closeShift(who, short[who] ?? 0);
    const first = await h.call('Manager', 'POST', `/api/pos/days/${id}/close`, {});
    if (first.statusCode === 200) return;
    const confirm = first.json().blockers?.riders_out?.confirm;
    if (!confirm) throw new Error(`close: ${first.body}`);
    await h.ok('Manager', 'POST', `/api/pos/days/${id}/close`, { riders_out_confirm: confirm }, 200);
  }
  async function closeShift(who: string, short = 0): Promise<void> {
    const shift = await f.currentShift(who);
    const expected = shift.figures.expected_cash as string;
    await h.ok(who, 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: subtractMoney(expected, `${short}.00`), expected_cash: expected, ...(short ? { note: 'Khulla' } : {}) }, 200);
  }
  const moveDay = (id: string, date: string) => asOwner(q => q('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [id, date]));

  /** Other test databases on the same server may hold a write transaction for a moment: asked again, as the page says. */
  async function saveOpening(amounts: Record<string, string> = {}, extra: Json = {}): Promise<Json> {
    for (let attempt = 0; ; attempt += 1) {
      const from = await get('Owner', `${API}/opening-balances/preview`);
      const lines = from.typed_accounts.filter((a: Json) => a.required).map((a: Json) => ({ account_id: a.id, debit: amounts[a.code] ?? '0' }));
      const answer = await tried('Owner', 'POST', '/opening-balances', { cut_off_at: from.cut_off_at, figures_hash: from.figures_hash, lines, ...extra });
      if (answer.status === 201) return answer.body;
      if (answer.error !== 'OPENING_TRY_AGAIN' || attempt === 5) throw new Error(JSON.stringify(answer));
    }
  }
  /** "Run now" until no day waits (for the same reason). */
  async function run(who = 'Owner'): Promise<Json> {
    const sum = { posted: 0, nothing: 0 };
    for (let attempt = 0; ; attempt += 1) {
      const answer = await post(who, `${API}/posting/run`, {}, 200);
      sum.posted += answer.posted;
      sum.nothing += answer.nothing;
      if (attempt === 5 || !answer.pending.some((x: Json) => x.reason === 'WAITING')) return { ...answer, ...sum };
    }
  }
  const entryLines = async (index: number): Promise<Json[]> => rows(
    `SELECT l.rule, a.code, l.debit::float AS debit, l.credit::float AS credit, l.remark, l.customer_id, l.rider_id, l.id
     FROM acc_entry e JOIN acc_entry_line l ON l.entry_id = e.id JOIN acc_account a ON a.id = l.account_id WHERE e.source_id = $1 ORDER BY l.line_no`, [day(index)]);
  /** `code: [debit, credit]` of the day's entry. */
  const perAccount = async (index: number, rules?: string[]): Promise<Record<string, [number, number]>> => {
    const result: Record<string, [number, number]> = {};
    for (const line of await entryLines(index)) {
      if (rules && !rules.includes(line.rule)) continue;
      const [debit, credit] = result[line.code] ?? [0, 0];
      result[line.code] = [debit + line.debit, credit + line.credit];
    }
    return result;
  };
  const checks = (date: string, who = 'Owner') => get(who, `${API}/checks?month=${date.slice(0, 7)}`);
  return { API, post, get, tried, rows, asOwner, accountId, closeDay, closeShift, moveDay, saveOpening, run, entryLines, perAccount, checks, addDays };
}
