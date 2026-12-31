import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { B, cash, purchaseBooks, type Json } from './helpers/purchase-books.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 5 "Data", 7 point 8, 10) on real
 * PostgreSQL: the upgrade of a database whose books run (also with a NaN in old data, and the new account's code in use), a re-run,
 * Down exact and refused, the waiting events posted afterwards; amounts that are not a number; TEMP tables and the stock guards.
 */
const MIGRATION = '202612310830_accounts_purchase_stock_entries';
const connectionString = process.env.TEST_DATABASE_URL!;
const k = purchaseBooks('mahir104bu');
const { h, w, on, rows } = k;

/** Every row of every table as one hash per table, without what this migration adds. */
async function state(): Promise<Json> {
  const result: Json = {};
  for (const { t } of await rows(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY 1`, [h.schema])) {
    if (['pgmigrations', 'acc_purchase_tax_setting', 'acc_month_close'].includes(t)) continue;
    const without = t === 'acc_account' ? `WHERE system_key IS DISTINCT FROM 'PURCHASE_TAX_CLAIM'` : t === 'acc_audit' ? `WHERE after_data->>'system_key' IS DISTINCT FROM 'PURCHASE_TAX_CLAIM'` : '';
    const row = t === 'acc_month' ? `(to_jsonb(x) - 'close_id')::text` : 'x::text';
    result[t] = (await rows(`SELECT count(*)::int || ':' || md5(COALESCE(string_agg(${row}, '|' ORDER BY ${row}), '')) AS m FROM ${t} x ${without}`))[0]!.m;
  }
  return result;
}
const definition = async () => (await rows(`
  SELECT 'f ' || p.proname || pg_get_functiondef(p.oid) || COALESCE(p.proacl::text, '') AS line FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prokind = 'f'
  UNION ALL SELECT 'c ' || c.relname || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || a.attnotnull
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL SELECT 'k ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = $1::regnamespace
  UNION ALL SELECT 't ' || t.tgenabled::text || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
  UNION ALL SELECT 'v ' || viewname || definition FROM pg_views WHERE schemaname = $2 ORDER BY 1`, [h.schema, h.schema])).map(r => r.line as string);
const up = () => runAuthoritativeMigrate(connectionString, h.schema);
const down = async () => { await runAuthoritativeMigrateDownTo(connectionString, h.schema, MIGRATION); await runAuthoritativeMigrateDown(connectionString, h.schema); };
const taxAccount = () => rows(`SELECT code, name, account_group, hand_allowed, active FROM acc_account WHERE system_key = 'PURCHASE_TAX_CLAIM'`);
/** One transaction as the runtime role; its error, or "committed". */
async function attempt(work: (c: PoolClient) => Promise<unknown>): Promise<string> {
  const client = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    await work(client);
    await client.query('COMMIT');
    return 'committed';
  } catch (error) {
    await client.query('ROLLBACK');
    return (error as Error).message;
  } finally { client.release(true); }
}

beforeAll(async () => {
  await k.world('2026-11-01');
  await down(); // the set-up's own tax account was never used, so it goes
  expect(await taxAccount()).toEqual([]);
  // The Owner has the code and the name in use already.
  await k.post('/api/accounts/accounts', { code: '1320', name: 'Kharid ka tax, wapas lena hai', account_group: 'ASSET' });
  const old = await on('2026-10-20', () => k.bill('2026-10-20', '100', '100'));
  await on('2026-11-01', () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
  await on('2026-11-05', () => k.bill('2026-11-05', '10', '100', { tax_amount: '40' }, [cash('OFFICE', '100')]));
  await on('2026-11-06', () => k.giveBack(old, '1'));
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('upgrade with running books', () => {
  it('a NaN in old data stops it: the message names table and row, nothing is changed; corrected, it can run', async () => {
    const id = (await rows(`SELECT id FROM purchase_bill WHERE receipt_date = '2026-11-05'`))[0]!.id;
    const clean = await state();
    await k.asOwner(q => q(`UPDATE purchase_bill SET tax_amount = 'NaN', bill_total = 'NaN' WHERE id = $1`, [id]));
    const before = await state();
    const failure = await up().then(() => null, (error: Json) => `${error.stdout}\n${error.stderr}`);
    expect(failure).toContain(`purchase_bill holds an amount that is not a number (NaN): 1 row(s), first ${id}`);
    expect(await state()).toEqual(before);
    expect((await rows('SELECT name FROM pgmigrations WHERE name = $1', [MIGRATION]))).toEqual([]);
    await k.asOwner(q => q('UPDATE purchase_bill SET tax_amount = 40, bill_total = 1040 WHERE id = $1', [id]));
    expect(await state()).toEqual(clean);
  }, 60_000);

  it('only the new account is added, with the next free code; a re-run is a no-op; Down restores schema and data exactly; Up again is identical', async () => {
    const before = { state: await state(), schema: await definition() };
    await up();
    const after = await definition();
    expect(await state()).toEqual(before.state);
    expect(await taxAccount()).toEqual([{ code: '1321', name: 'Kharid ka tax, wapas lena hai (software)', account_group: 'ASSET', hand_allowed: true, active: true }]);
    expect((await up()).stdout).toContain('No migrations to run!');
    await down();
    expect({ state: await state(), schema: await definition() }).toEqual(before);
    await up();
    expect({ state: await state(), schema: await definition() }).toEqual({ state: before.state, schema: after });
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
  }, 240_000);

  it('every function of the slice has a fixed search_path and no EXECUTE for PUBLIC', async () => {
    const mine = (await rows(`SELECT p.proname AS name, p.proconfig @> ARRAY[$2::text] AS pinned, COALESCE(p.proacl::text, '=X/') ~ '[{,]=X/' OR p.proacl IS NULL AS open
      FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.proname = ANY ($3)`, [h.schema, `search_path=${h.schema}, pg_temp`,
      ['inventory_accounts_events_read', 'inventory_accounts_event_read', 'inventory_accounts_month_read', 'inventory_accounts_supplier_days_read', 'inventory_accounts_stock_days_read',
        'acc_purchase_tax_claimed', 'acc_event_day', 'acc_pending_events', 'acc_event_lines', 'acc_post_event', 'acc_sort_pairs', 'acc_month_figures', 'acc_check_month_lock', 'acc_close_month']]));
    expect(mine).toHaveLength(14);
    expect(mine.filter(x => !x.pinned || x.open)).toEqual([]);
  });

  it('the events of before are posted, the month is locked; Down is then refused and changes nothing', async () => {
    expect((await k.run()).sort()).toEqual(['PURCHASE_BILL SAVED POSTED', 'PURCHASE_RETURN SAVED POSTED', 'SUPPLIER_PART COUNTED POSTED']);
    expect(await k.balance('1321')).toBe(40);
    expect((await k.close('2026-11-01', 'Owner', [w.store])).status).toBe(200);
    const before = await state();
    await expect(down()).rejects.toThrow(/refused/);
    expect(await state()).toEqual(before);
  }, 60_000);
});

describe('amounts are numbers; the stock guards read the real tables', () => {
  beforeAll(async () => {
    // The software of today needs the migrations after this one too (a wastage: PKQ-313).
    await up();
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await k.waste('1');
    await k.adjust('1');
    await k.finalise(await k.startCount(w.store, '90'));
    await k.pay('5', [cash('OFFICE', '5')]);
    await k.post(`/api/inventory/supplier-balances/${w.s2}/opening`, { side: 'WE_OWE', amount: '700', as_of_date: '2026-08-01', expected_version: 0 });
  });

  it('every amount column of the 23 tables refuses NaN, also past the triggers', async () => {
    const columns = await rows(`SELECT c.relname AS t, a.attname AS c, pg_get_constraintdef(x.oid) AS d FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.atttypid = 'numeric'::regtype AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      WHERE x.conname = c.relname || '_no_nan' AND c.relnamespace = $1::regnamespace`, [h.schema]);
    expect(new Set(columns.map(x => x.t)).size).toBe(23);
    let tried = 0;
    for (const x of columns) {
      expect(x.d).toContain(`(${x.c} <> 'NaN'::numeric)`);
      if ((await rows(`SELECT 1 FROM ${x.t} LIMIT 1`)).length === 0) continue;
      tried += 1;
      await expect(k.asOwner(q => q(`UPDATE ${x.t} SET ${x.c} = 'NaN'`))).rejects.toThrow(/violates check constraint/);
    }
    expect(tried).toBeGreaterThan(50);
  }, 60_000);

  it('as the runtime role: a hand-written entry of NaN on both sides and an old balance of NaN', async () => {
    const hash = 'a'.repeat(64);
    const [office, bank] = [await k.accountId('1020'), await k.accountId('1110')];
    expect(await attempt(async c => {
      const id = randomUUID();
      await c.query(`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, created_by, request_key, request_hash) VALUES ($1, $2, 'TRANSFER', acc_today(), 'x', $3, 'nan1', $4)`, [id, B, h.users.Owner!.id, hash]);
      for (const [no, account, debit, credit] of [[1, office, 'NaN', 0], [2, bank, 0, 'NaN']]) {
        await c.query('INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)', [B, id, no, account, debit, credit]);
      }
    })).toMatch(/acc_entry_line_no_nan/);
    expect(await attempt(c => c.query(`INSERT INTO supplier_opening_balance (id, branch_id, supplier_id, amount, as_of_date, created_by, request_key, request_hash)
      VALUES (gen_random_uuid(), $1, $2, 'NaN', '2026-08-01', $3, 'nan2', $4)`, [B, w.s1, h.users.Owner!.id, hash]))).toMatch(/supplier_opening_balance_no_nan/);
  });

  it('goods without a receipt are refused, also with a TEMP goods_receipt_line; every guard of the sources has a fixed search_path', async () => {
    const move = (temp?: string) => attempt(async c => {
      const id = randomUUID();
      if (temp) await c.query(temp.replaceAll('$ID', `'${id}'`));
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'RECEIPT', 50)`, [id, w.item, w.store]);
    });
    const plain = await move();
    expect(plain).toMatch(/RECEIPT_NOT_LINKED/);
    expect(await move(`CREATE TEMP TABLE goods_receipt_line AS SELECT * FROM ${h.schema}.goods_receipt_line LIMIT 1; UPDATE goods_receipt_line SET stock_movement_id = $ID, base_quantity = 50, item_id = '${w.item}'`)).toBe(plain);
    expect(await rows(`SELECT DISTINCT p.proname FROM pg_proc p JOIN pg_trigger t ON t.tgfoid = p.oid JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal AND p.proname <> 'inventory_reject_history_mutation'
        AND c.relname ~ '^(stock_movement|item_cost|wastage|stock_count|stock_adjustment|stock_transfer|goods_receipt|purchase_(bill|return)|supplier_(payment|opening|cheque)|acc_)'
        AND NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) x WHERE x LIKE 'search_path=%')`, [h.schema])).toEqual([]);
  });
});
