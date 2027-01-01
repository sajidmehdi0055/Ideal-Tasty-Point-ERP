import type { AuthContext } from '../../../src/auth/context.js';
import { PgAccountsRepository } from '../../../src/accounts/persistence/pg-accounts-repository.js';
import type { PendingEvent } from '../../../src/accounts/domain/stock-entries.js';
import { createHarness, uniq } from './pos2-harness.js';

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export const B = 'branch-main';
export const cash = (from: 'COUNTER' | 'OFFICE', amount: string): Json => ({ method: 'CASH', cash_from: from, amount });

/**
 * Mahir 10.4b: books with purchases and stock over past months. Everything is written through the API today and then moved, with
 * the schema owner's rights, to the day it stands for (`on`), so that the dates and moments fit each other as in a real month.
 */
export function purchaseBooks(prefix: string) {
  const h = createHarness(prefix);
  let keyNo = 0;
  const key = () => ({ 'idempotency-key': `${prefix}-${keyNo += 1}` });
  const tried = async (who: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => {
    const response = await h.call(who, method, url, body, method === 'POST' ? key() : {});
    return { status: response.statusCode, error: response.json().error as string | undefined, body: response.json() as Json };
  };
  const post = async (url: string, body: unknown, status = 201, who = 'Owner') => (await h.ok(who, 'POST', url, body, status, key())).json() as Json;
  const get = async (url: string, who = 'Owner') => (await h.ok(who, 'GET', url)).json() as Json;
  const rows = async (sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows as Json[];
  /** As the runtime role. */
  const rt = async (sql: string, params: unknown[] = []) => (await h.runtime.query(sql, params)).rows as Json[];
  const repository = new PgAccountsRepository(h.runtime);

  let columns: { t: string; tz: string[]; d: string[] }[] = [];
  /** Past the guards, in one transaction. */
  async function asOwner(work: (q: (sql: string, params?: unknown[]) => Promise<Json[]>) => Promise<unknown>): Promise<void> {
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await work(async (sql, params = []) => (await client.query(sql, params)).rows as Json[]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  /** Does `work` and moves everything it wrote to `time` of `date` (today's dates in it become `date`). */
  async function on<T>(date: string, work: () => Promise<T>, time = '12:00'): Promise<T> {
    // Read every time: a migration test goes Down between two calls, and a table of the newer schema is then gone.
    columns = (await rows(
      `SELECT c.table_name AS t, array_agg(c.column_name::text) FILTER (WHERE c.data_type LIKE 'timestamp with%') AS tz, array_agg(c.column_name::text) FILTER (WHERE c.data_type = 'date') AS d
       FROM information_schema.columns c JOIN information_schema.tables b USING (table_schema, table_name)
       WHERE c.table_schema = $1 AND b.table_type = 'BASE TABLE' AND c.is_generated = 'NEVER' AND c.table_name NOT IN ('app_user', 'pgmigrations')
         AND c.table_name !~ 'session|refresh|login|outbox|notification|identity' GROUP BY 1`, [h.schema])).filter(x => x.tz).map(x => ({ t: x.t, tz: x.tz, d: x.d ?? [] }));
    const since = (await rows('SELECT clock_timestamp()::text AS t'))[0]!.t as string;
    const result = await work();
    await asOwner(async q => {
      const { delta, today } = (await q(`SELECT (clock_timestamp() - (($1 || ' ' || $2)::timestamp AT TIME ZONE 'Asia/Karachi'))::text AS delta,
        to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS today`, [date, time]))[0]!;
      for (const x of columns) {
        const sets = [...x.tz.map(c => `${c} = CASE WHEN ${c} >= $1::timestamptz THEN ${c} - $2::interval ELSE ${c} END`), ...x.d.map(c => `${c} = CASE WHEN ${c} = $3::date THEN $4::date ELSE ${c} END`)];
        await q(`UPDATE ${x.t} SET ${sets.join(', ')} WHERE $3::date IS NOT NULL AND $4::date IS NOT NULL AND (${x.tz.map(c => `${c} >= $1::timestamptz`).join(' OR ')})`, [since, delta, today, date]);
      }
    });
    return result;
  }

  /** Asked again while a write transaction of another database of the server is open, as every caller does. */
  async function settled<T>(ask: () => Promise<T>, waits: (answer: T) => boolean): Promise<T> {
    for (let n = 0; ; n += 1) {
      const answer = await ask();
      if (!waits(answer) || n === 60) return answer;
      await new Promise(done => setTimeout(done, 100));
    }
  }
  const never = () => false;
  const postOne = (kind: string, id: string, step: string, branch = B): Promise<string> =>
    settled(() => repository.postEvent(branch, { kind, source_id: id, step } as PendingEvent, 3000, never), x => x === 'NOT_SETTLED' || x === 'BUSY');
  /** Every pending event once, in the worker's order: "kind step answer". */
  async function run(): Promise<string[]> {
    const done: string[] = [];
    for (const event of await repository.pendingEvents(B)) if (event.reason === 'WAITING') done.push(`${event.kind} ${event.step} ${await postOne(event.kind, event.source_id, event.step)}`);
    return done;
  }
  /** "Run now" of the API until nothing waits. */
  async function runNow(): Promise<{ posted: number; nothing: number; pending: Json[] }> {
    const sum = { posted: 0, nothing: 0 };
    const last = await settled(async () => {
      const answer = await post('/api/accounts/posting/run', {}, 200);
      sum.posted += answer.posted_events;
      sum.nothing += answer.nothing_events;
      return answer;
    }, answer => answer.busy || answer.pending_events.some((x: Json) => x.reason === 'WAITING'));
    return { ...sum, pending: last.pending_events };
  }
  const monthId = async (start: string): Promise<string> => (await rows('SELECT id FROM acc_month WHERE branch_id = $1 AND start_date = $2::date', [B, start]))[0]!.id;
  const close = async (start: string, who = 'Owner', accept?: string[]) => {
    const id = await monthId(start);
    return settled(() => tried(who, 'POST', `/api/accounts/months/${id}/lock`, accept ? { accept_uncounted: accept } : {}), x => x.error === 'TRY_AGAIN');
  };
  const monthOf = async (start: string, who = 'Owner'): Promise<Json> => (await get('/api/accounts/years', who)).years.flatMap((y: Json) => y.months).find((m: Json) => m.start_date === start);

  const lines = (id: string, step?: string) => rows(
    `SELECT l.rule, a.code, (l.debit - l.credit)::float AS amount, l.remark, to_char(e.entry_date, 'YYYY-MM-DD') AS date, to_char(e.event_date, 'YYYY-MM-DD') AS event, e.id AS entry_id
     FROM acc_entry e JOIN acc_entry_line l ON l.entry_id = e.id JOIN acc_account a ON a.id = l.account_id
     WHERE e.source_id = $1 AND ($2::text IS NULL OR e.source_step = $2) ORDER BY e.entry_number, l.line_no`, [id, step ?? null]);
  const flat = (list: Json[]) => list.map(l => [l.rule, l.code, l.amount]);
  const balance = async (code: string, at = '2099-01-01', supplier: string | null = null) => Number((await rows(
    `SELECT COALESCE(sum(l.debit - l.credit), 0)::text AS b FROM acc_ledger_line l JOIN acc_account a ON a.id = l.account_id
     WHERE a.branch_id = $1 AND a.code = $2 AND l.entry_date <= $3::date AND ($4::uuid IS NULL OR l.supplier_id = $4)`, [B, code, at, supplier]))[0]!.b);
  const accountId = async (code: string, branch = B) => (await rows('SELECT id FROM acc_account WHERE branch_id = $1 AND code = $2', [branch, code]))[0]!.id as string;
  /** The parts of a payment or bill, in their order. */
  const partsOf = async (id: string) => (await rows('SELECT id FROM supplier_payment_part WHERE payment_id = $1 OR purchase_bill_id = $1 ORDER BY part_no', [id])).map(x => x.id as string);

  const w = { store: '', store2: '', item: '', line: {} as Json, s1: '', s2: '', bank: '', wallet: '' };
  async function world(start: string): Promise<void> {
    await h.setUp();
    await h.addUser('Manager', 'MANAGER');
    await h.addUser('Closer', 'MANAGER', { overrides: [['accounts.period.lock', 'GRANT']] });
    await h.addUser('Accountant', 'ACCOUNTANT');
    const place = async (name: string) => (await post('/api/inventory/locations', { name, location_type: 'STORE' })).id as string;
    w.store = await place('Main Store');
    w.store2 = await place('Second Store');
    const item = await post('/api/inventory/items', { item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
    const brand = await post('/api/inventory/brands', { name: uniq('Brand') });
    const pack = await post('/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: 'a0000000-0000-4000-8000-000000000009', conversion_factor: '1' });
    w.item = item.id;
    w.line = { item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id };
    w.s1 = (await post('/api/inventory/suppliers', { name: 'Supplier One', type: 'CREDIT' })).id;
    w.s2 = (await post('/api/inventory/suppliers', { name: 'Supplier Two', type: 'CREDIT' })).id;
    w.bank = (await post('/api/pos/payment-methods', { name: 'Test Bank', kind: 'BANK', reference_required: true, account_no: '0123-4567890-01', sort_order: 5 })).id;
    w.wallet = (await post('/api/pos/payment-methods', { name: 'Test Wallet', kind: 'ONLINE', reference_required: false, sort_order: 6 })).id;
    await post('/api/accounts/setup', { start_date: start });
    await h.ok('Owner', 'PUT', `/api/accounts/links/methods/${w.bank}`, { account_id: await accountId('1110') });
  }
  async function opening(typed: Record<string, string>): Promise<Json> {
    const saved = await settled(async () => {
      const from = await get('/api/accounts/opening-balances/preview');
      return tried('Owner', 'POST', '/api/accounts/opening-balances', { cut_off_at: from.cut_off_at, figures_hash: from.figures_hash,
        lines: from.typed_accounts.filter((a: Json) => a.required).map((a: Json) => ({ account_id: a.id, debit: typed[a.code] ?? '0' })) });
    }, x => x.error === 'OPENING_TRY_AGAIN');
    if (saved.status !== 201) throw new Error(JSON.stringify(saved));
    return saved.body;
  }
  const bill = (date: string, packs: string, rate: string, extra: Json = {}, payments: Json[] = [], place = w.store, supplier = w.s1) => post('/api/inventory/receipts', {
    supplier_id: supplier, location_id: place, receipt_date: date, lines: [{ ...w.line, pack_quantity: packs, rate }],
    bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: String(payments.reduce((sum, p) => sum + Number(p.amount), 0)), payments, ...extra },
  });
  const giveBack = (receipt: Json, packs: string) => post('/api/inventory/purchase-returns', { receipt_id: receipt.id, lines: [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: packs, reason: 'Kharab' }] });
  const pay = (amount: string, parts: Json[], who = 'Owner', direction = 'TO_SUPPLIER') => post('/api/inventory/supplier-payments', { direction, supplier_id: w.s1, amount, parts }, 201, who);
  async function waste(quantity: string, item = w.item): Promise<Json> {
    const entry = await post('/api/inventory/wastage', { kind: 'RAW', location_id: w.store, item_id: item, quantity, reason: 'SPOILED' });
    if (entry.status === 'PENDING') await post(`/api/inventory/wastage/${entry.id}/decision`, { decision: 'APPROVE' }, 200);
    return entry;
  }
  const adjust = async (quantity: string) => {
    const reasons = await get('/api/inventory/stock-adjustments/reasons') as unknown as Json[];
    return post('/api/inventory/stock-adjustments', { location_id: w.store, lines: [{ item_id: w.item, direction: 'DOWN', quantity, reason_id: reasons.find(x => x.direction === 'DOWN' && !x.note_required)!.id }] });
  };
  async function startCount(place: string, quantity: string): Promise<Json> {
    const count = await post('/api/inventory/counts', { location_id: place, item_ids: [w.item], count_type: 'DAILY' });
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: count.lines[0].id, counted_quantity: quantity }] });
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
    return count;
  }
  async function finalise(count: Json): Promise<void> {
    const reasons = await get('/api/inventory/counts/reasons') as unknown as Json[];
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1, reasons: [{ line_id: count.lines[0].id, reason_id: reasons.find(x => x.name === 'Pata nahi chala')!.id }] }, 200);
  }
  const setTax = (value: boolean) => h.ok('Owner', 'PUT', '/api/accounts/purchase-tax', { claimed_back: value });
  const contextOf = (who: string): Promise<AuthContext> => h.contextOf(h.users[who]!.id);
  return { h, w, tried, post, get, rows, rt, asOwner, on, settled, repository, postOne, run, runNow, monthId, close, monthOf, lines, flat, balance, accountId, partsOf, world, opening,
    bill, giveBack, pay, waste, adjust, startCount, finalise, setTax, contextOf };
}
