import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receivedByPoLines } from '../../src/inventory/contracts/purchaser-reads.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * PUR-2 database rules (docs/engineering/pur-2-contract.md 2.2, 14.1): the
 * backfill of PUR-1 purchases in every state, Up again after Down, the Down
 * refusals and exact restore, the guards as the runtime role (item 2) and the
 * account lock between two pool clients (item 3). PUR-1's role-list test
 * (item 4) runs in purchaser-pur1-db-postgres.test.ts. POS-5's migration is not
 * on this branch, so "with POS-5's migration before and after" is re-run at merge.
 */
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const execFileAsync = promisify(execFile);
/** node-pg-migrate's `up N`: every migration before PUR-2. */
const PREVIOUS = String(readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < '202612190010').length);
const BRANCH = 'b1';
const HASH = 'a'.repeat(64);
const TODAY = `(now() AT TIME ZONE 'Asia/Karachi')::date`;
type Q = Pick<PoolClient, 'query'>;

async function dump(schema: string): Promise<string> {
  const { stdout } = await execFileAsync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', '-n', schema, '-d', connectionString!],
    { maxBuffer: 64 * 1024 * 1024 });
  return stdout.replaceAll(schema, 'SCHEMA').split('\n').filter(line => !line.startsWith('-- Dumped') && !line.startsWith('\\restrict') && !line.startsWith('\\unrestrict')).join('\n');
}

/** Runs `fn` with triggers (and so FK checks) off: fixtures and clean-up only, never the rule under test. */
async function replica<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('SET session_replication_role = replica');
    return await fn(c);
  } finally {
    await c.query('SET session_replication_role = origin');
    c.release();
  }
}

describe('PUR-2 database (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `pur2db_${suffix}`;
  const role = `pur2db_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 4 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 6 });
  const ids: Record<string, string> = {};
  const user = async (name: string, userRole: string, pool: Pool = admin) => {
    const id = randomUUID();
    await pool.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, $2, $3, $4, $5, 'scrypt$1$1$1$YQ==$YQ==')`,
      [id, `${name.toLowerCase()}.${suffix.slice(0, 6)}`, name, userRole, BRANCH]);
    ids[name] = id;
    return id;
  };
  let pack = '';
  let item = '';
  let brand = '';
  let supplier = '';
  async function po(assignee: string): Promise<{ id: string; line: string }> {
    const id = randomUUID();
    await runtime.query(`INSERT INTO purchase_order (id, branch_id, supplier_id, order_date, assigned_purchaser_id, assigned_by)
      VALUES ($1, $2, $3, ${TODAY} - 5, $4, $5)`, [id, BRANCH, supplier, assignee, ids.Manager]);
    const line = randomUUID();
    await runtime.query(`INSERT INTO purchase_order_line (id, purchase_order_id, revision, line_no, item_id, brand_id, pack_variant_id, ordered_quantity)
      VALUES ($1, $2, 1, 1, $3, $4, $5, 10)`, [line, id, item, brand, pack]);
    return { id, line };
  }
  /** A draft with one line, total 10. */
  async function draft(c: Q, order: { id: string; line: string }, purchaser: string, payment: 'CASH' | 'CREDIT' = 'CASH'): Promise<string> {
    const id = randomUUID();
    await c.query(`INSERT INTO purchaser_purchase (id, branch_id, purchase_order_id, purchaser_id, purchased_on, shop_name, no_bill, no_bill_reason, total, payment)
      VALUES ($1, $2, $3, $4, ${TODAY}, 'Bazaar', true, 'no slip', 10, $5)`, [id, BRANCH, order.id, purchaser, payment]);
    await c.query(`INSERT INTO purchaser_purchase_line (id, purchase_id, revision, line_no, purchase_order_line_id, pack_variant_id, quantity, rate, amount)
      VALUES ($1, $2, 1, 1, $3, $4, 2, 5, 10)`, [randomUUID(), id, order.line, pack]);
    return id;
  }
  const submit = (c: Q, purchase: string) => c.query(`UPDATE purchaser_purchase SET status = 'SUBMITTED' WHERE id = $1`, [purchase]);
  interface Entry {
    kind: string; purchaser: string; amount: string; by: string; id?: string; source?: string; posCash?: string;
    purchase?: string; settlement?: string; line?: string; reason?: string; dayOffset?: number;
  }
  const entry = (c: Q, e: Entry) => c.query(`INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, source,
      pos_cash_entry_id, purchase_id, settlement_id, purchase_order_line_id, reason, recorded_by)
    VALUES ($1, $2, $3, $4, $5, ${TODAY} + $6::int, $7, $8, $9, $10, $11, $12, $13)`,
  [e.id ?? randomUUID(), BRANCH, e.purchaser, e.kind, e.amount, e.dayOffset ?? 0, e.source ?? null, e.posCash ?? null, e.purchase ?? null,
    e.settlement ?? null, e.line ?? null, e.reason ?? null, e.by]);
  const settlement = (c: Q, purchaser: string, before: string, returned: string, paid: string, by: string, id = randomUUID()) => c.query(
    `INSERT INTO purchaser_settlement (id, branch_id, purchaser_id, balance_before, returned_amount, paid_amount, balance_after, settled_by)
     VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6::numeric, $4::numeric - $5::numeric + $6::numeric, $7)`,
    [id, BRANCH, purchaser, before, returned, paid, by]);
  const balance = async (purchaser: string) =>
    (await admin.query(`SELECT COALESCE(sum(amount), 0)::text AS b FROM purchaser_cash_entry WHERE purchaser_id = $1`, [purchaser])).rows[0].b as string;
  /** A POS CASH_OUT row as the POS contract writes it (fixture: the POS shift rules are POS's own tests). */
  const cashOut = (by: string, amount: string, key: string) => replica(admin, async c => {
    const id = randomUUID();
    await c.query(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, reason, request_key, request_hash, created_by)
      VALUES ($1, $2, $3, 'CASH_OUT', $4, 'Purchaser advance', $5, $6, $7)`, [id, BRANCH, randomUUID(), amount, key, HASH, by]);
    return id;
  });
  const account = (purchaser: string) => runtime.query(`INSERT INTO purchaser_account (purchaser_id, branch_id) VALUES ($1, $2)`, [purchaser, BRANCH]);
  async function inTx(fn: (c: PoolClient) => Promise<unknown>): Promise<void> {
    const c = await runtime.connect();
    try {
      await c.query('BEGIN');
      await fn(c);
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
  }

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    for (const [name, r] of [['Owner', 'OWNER'], ['Manager', 'MANAGER'], ['Cashier', 'CASHIER'], ['Keeper', 'STORE_KEEPER'],
      ['Aslam', 'PURCHASER'], ['Bilal', 'PURCHASER'], ['Idle', 'PURCHASER'], ['Former', 'PURCHASER']] as const) await user(name, r);
    for (const name of ['Aslam', 'Bilal', 'Idle', 'Former']) await account(ids[name]!);
    await admin.query(`UPDATE app_user SET active = false WHERE id = $1`, [ids.Idle]);
    await admin.query(`UPDATE app_user SET role = 'STORE_KEEPER' WHERE id = $1`, [ids.Former]);
    const uom = (await admin.query(`SELECT id FROM uom_master WHERE name = 'TIN'`)).rows[0].id;
    item = randomUUID(); brand = randomUUID(); pack = randomUUID(); supplier = randomUUID();
    await admin.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, $2, 'Rice', 'RAW_MATERIAL', $3, 'Generic')`, [item, BRANCH, uom]);
    await admin.query(`INSERT INTO brand_master (id, name) VALUES ($1, $2)`, [brand, `Brand ${suffix.slice(0, 6)}`]);
    await admin.query(`INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor) VALUES ($1, $2, $3, $4, 20)`, [pack, item, brand, uom]);
    await admin.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, $2, 'CREDIT')`, [supplier, `Supplier ${suffix.slice(0, 6)}`]);
  }, 120_000);
  afterAll(async () => {
    await runtime.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`);
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
  });

  it('upgrade with PUR-1 data in six states writes exactly the backfill; Down restores exactly; Up again; Down refusals (14.1 item 1)', async () => {
    const up = `pur2up_${suffix.slice(0, 12)}`;
    await admin.query(`CREATE SCHEMA ${up}`);
    await runAuthoritativeMigrate(connectionString, up, PREVIOUS);
    const pool = new Pool({ connectionString, options: `-c search_path=${up}`, max: 2 });
    try {
      const u: Record<string, string> = {};
      const rows: Record<string, string> = {};
      // PUR-1 data as PUR-1 left it (fixture rows; PO and receipt references are not followed by the backfill).
      await replica(pool, async c => {
        for (const [name, r] of [['Manager', 'MANAGER'], ['Aslam', 'PURCHASER'], ['Bilal', 'PURCHASER']] as const) {
          u[name] = randomUUID();
          await c.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, $2, $3, $4, $5, 'scrypt$1$1$1$YQ==$YQ==')`,
            [u[name], `${name.toLowerCase()}.up`, name, r, BRANCH]);
        }
        const purchase = async (key: string, status: string, payment: string, total: string, extra: { submitted?: string; cancelled?: string; received?: boolean }) => {
          const id = randomUUID();
          rows[key] = id;
          await c.query(`INSERT INTO purchaser_purchase (id, purchase_number, branch_id, purchase_order_id, purchaser_id, status, shop_name, purchased_on,
              payment, total, submitted_at, cancelled_at, cancelled_by, cancel_reason, received_goods_receipt_id, received_at, received_by, receive_source)
            VALUES ($1, $2, $3, $4, $5, $6, 'Bazaar', ${TODAY} - 1, $7, $8, $9::timestamptz, $10::timestamptz, $11, $12, $13, $14::timestamptz, $15, $16)`,
          [id, `PUR-${key}`, BRANCH, randomUUID(), u.Aslam, status, payment, total, extra.submitted ?? null, extra.cancelled ?? null,
            extra.cancelled ? u.Manager : null, extra.cancelled && extra.submitted ? 'wrong shop' : null,
            extra.received ? randomUUID() : null, extra.received ? '2026-12-12T10:00:00Z' : null, extra.received ? u.Manager : null,
            extra.received ? 'RECEIPT' : null]);
          const audit = (action: string, actor: string, actorRole: string, session: string) => c.query(
            `INSERT INTO purchaser_purchase_audit (id, branch_id, purchase_id, action, actor_id, actor_role, session_id, before_data, after_data)
             VALUES ($1, $2, $3, $4, $5, $6, $7, '{}', '{}')`, [randomUUID(), BRANCH, id, action, actor, actorRole, session]);
          if (extra.submitted) await audit('SUBMIT', u.Aslam!, 'PURCHASER', `s-${key}`);
          if (extra.cancelled) await audit('CANCEL', u.Manager!, 'MANAGER', `c-${key}`);
        };
        await purchase('draft', 'DRAFT', 'CASH', '10', {});
        await purchase('cash', 'SUBMITTED', 'CASH', '100', { submitted: '2026-12-11T09:00:00Z' });
        await purchase('credit', 'SUBMITTED', 'CREDIT', '70', { submitted: '2026-12-11T09:00:00Z' });
        await purchase('undone', 'CANCELLED', 'CASH', '40', { submitted: '2026-12-11T09:00:00Z', cancelled: '2026-12-12T20:30:00Z' });
        await purchase('dropped', 'CANCELLED', 'CASH', '15', { cancelled: '2026-12-12T08:00:00Z' });
        await purchase('received', 'RECEIVED', 'CASH', '25', { submitted: '2026-12-11T09:00:00Z', received: true });
      });
      const before = await dump(up);
      const backfill = async () => (await pool.query(`
        SELECT p.purchase_number AS n, e.kind, e.amount::text, e.origin, e.recorded_by = $1 AS by_purchaser, e.recorded_role, e.session_id,
               e.entry_date = CASE e.kind WHEN 'PURCHASE' THEN p.purchased_on ELSE (p.cancelled_at AT TIME ZONE 'Asia/Karachi')::date END AS dated,
               e.created_at = CASE e.kind WHEN 'PURCHASE' THEN p.submitted_at ELSE p.cancelled_at END AS timed
        FROM purchaser_cash_entry e JOIN purchaser_purchase p ON p.id = e.purchase_id ORDER BY 1, 2`, [u.Aslam])).rows;
      const expected = [
        { n: 'PUR-cash', kind: 'PURCHASE', amount: '-100.00', origin: 'MIGRATION', by_purchaser: true, recorded_role: 'PURCHASER', session_id: 's-cash', dated: true, timed: true },
        { n: 'PUR-received', kind: 'PURCHASE', amount: '-25.00', origin: 'MIGRATION', by_purchaser: true, recorded_role: 'PURCHASER', session_id: 's-received', dated: true, timed: true },
        { n: 'PUR-undone', kind: 'PURCHASE', amount: '-40.00', origin: 'MIGRATION', by_purchaser: true, recorded_role: 'PURCHASER', session_id: 's-undone', dated: true, timed: true },
        { n: 'PUR-undone', kind: 'PURCHASE_CANCELLED', amount: '40.00', origin: 'MIGRATION', by_purchaser: false, recorded_role: 'MANAGER', session_id: 'c-undone', dated: true, timed: true },
      ];
      const accounts = async () => (await pool.query(`SELECT a.purchaser_id, a.live_version::int AS v, COALESCE(sum(e.amount), 0)::text AS balance
        FROM purchaser_account a LEFT JOIN purchaser_cash_entry e ON e.purchaser_id = a.purchaser_id GROUP BY 1, 2 ORDER BY 3`)).rows;
      const expectedAccounts = [{ purchaser_id: u.Aslam, v: 0, balance: '-125.00' }, { purchaser_id: u.Bilal, v: 0, balance: '0' }];

      // `up 1`: PUR-2 only (later slices, POS-5 202612200010 …, stay out until the no-op check below).
      await runAuthoritativeMigrate(connectionString, up, '1');
      expect(await backfill()).toEqual(expected);
      expect(await accounts()).toEqual(expectedAccounts);
      // A clean Down (only MIGRATION rows) restores the schema exactly and keeps PUR-1's data; Up again writes the same backfill.
      await runAuthoritativeMigrateDown(connectionString, up);
      expect(await dump(up)).toBe(before);
      expect((await pool.query('SELECT count(*)::int AS n FROM purchaser_purchase')).rows[0].n).toBe(6);
      await runAuthoritativeMigrate(connectionString, up, '1');
      expect(await backfill()).toEqual(expected);
      expect(await accounts()).toEqual(expectedAccounts);
      // Up to the head leaves PUR-2's backfill as it was; later slices (no data of their own here) roll back first,
      // so every Down below is of PUR-2 itself.
      await runAuthoritativeMigrate(connectionString, up);
      expect(await backfill()).toEqual(expected);
      await runAuthoritativeMigrateDownTo(connectionString, up, '202612190010_purchaser_pur2');

      const refuse = async (setup: (c: PoolClient) => Promise<unknown>, undo: string, message: RegExp) => {
        const c = await pool.connect();
        try { await setup(c); } finally { c.release(); }
        await expect(runAuthoritativeMigrateDown(connectionString, up)).rejects.toThrow(message);
        await replica(pool, c => c.query(undo));
      };
      await refuse(c => c.query(`INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, reason, recorded_by)
          VALUES ($1, $2, $3, 'EXPENSE', -5, ${TODAY}, 'rickshaw fare', $3)`, [randomUUID(), BRANCH, u.Aslam]),
      `DELETE FROM purchaser_cash_entry WHERE origin = 'APP'`, /purchaser money records exist/);
      await refuse(c => c.query(`UPDATE purchaser_account SET live_version = 1 WHERE purchaser_id = $1`, [u.Bilal]),
        `UPDATE purchaser_account SET live_version = 0`, /purchaser money records exist/);
      await refuse(c => c.query(`INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, user_id, location_ids, view_permission, live_version, seq, op, fields, home_node)
          VALUES ($1, 'PURCHASER_ACCOUNT', $2::text, $2::uuid, $2::uuid, '{}', 'purchaser.account.view_all', 1, 999999, 'UPSERT', $3, 'n1')`,
      [BRANCH, u.Bilal, JSON.stringify({ purchaser_id: u.Bilal, purchaser_name: 'Bilal', entry_count: 0, last_entry_at: null, live_version: 1 })]),
      `DELETE FROM data_change WHERE entity_type = 'PURCHASER_ACCOUNT'`, /account events or notifications exist/);
      await refuse(c => c.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'purchaser.account.own', 'DENY', $2)`,
        [u.Aslam, u.Manager]), `DELETE FROM user_permission_override`, /per-user overrides of PUR-2 permissions/);
      // Nothing changed by the refusals: the clean Down still restores exactly.
      await runAuthoritativeMigrateDown(connectionString, up);
      expect(await dump(up)).toBe(before);
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${up} CASCADE`);
    }
  }, 240_000);

  it('the backfill refuses a submitted cash purchase without its SUBMIT audit row (2.2 section 7)', async () => {
    const up = `pur2bf_${suffix.slice(0, 12)}`;
    await admin.query(`CREATE SCHEMA ${up}`);
    await runAuthoritativeMigrate(connectionString, up, PREVIOUS);
    const pool = new Pool({ connectionString, options: `-c search_path=${up}`, max: 1 });
    try {
      const p = randomUUID();
      await replica(pool, async c => {
        await c.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'a.bf', 'A', 'PURCHASER', $2, 'scrypt$1$1$1$YQ==$YQ==')`, [p, BRANCH]);
        await c.query(`INSERT INTO purchaser_purchase (id, purchase_number, branch_id, purchase_order_id, purchaser_id, status, shop_name, purchased_on, total, submitted_at)
          VALUES ($1, 'PUR-1', $2, $1, $3, 'SUBMITTED', 'Bazaar', ${TODAY}, 5, now())`, [randomUUID(), BRANCH, p]);
      });
      await expect(runAuthoritativeMigrate(connectionString, up)).rejects.toThrow(/has no SUBMIT audit row/);
      expect((await pool.query(`SELECT to_regclass('purchaser_cash_entry') AS t`)).rows[0].t).toBeNull();
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${up} CASCADE`);
    }
  }, 120_000);

  it('as the runtime role: history never changes; accounts only bump live_version (14.1 item 2)', async () => {
    await entry(runtime, { kind: 'ADVANCE', purchaser: ids.Aslam!, amount: '1000', by: ids.Manager!, source: 'HAND' });
    const e = (await admin.query(`SELECT id FROM purchaser_cash_entry LIMIT 1`)).rows[0].id;
    const s = randomUUID();
    await inTx(async c => {
      await settlement(c, ids.Aslam!, await balance(ids.Aslam!), '100', '0', ids.Manager!, s);
      await entry(c, { kind: 'RETURNED', purchaser: ids.Aslam!, amount: '-100', by: ids.Manager!, settlement: s });
    });
    expect((await admin.query(`SELECT settlement_number FROM purchaser_settlement WHERE id = $1`, [s])).rows[0].settlement_number).toMatch(/^SET-\d{6,}$/);
    const order = await po(ids.Aslam!);
    const adj = randomUUID();
    await entry(runtime, { id: adj, kind: 'ADJUSTMENT', purchaser: ids.Aslam!, amount: '-5', by: ids.Manager!, line: order.line, reason: 'short weight' });
    const r = randomUUID();
    await runtime.query(`INSERT INTO purchaser_match_review (id, branch_id, purchase_order_id, purchase_order_line_id, outcome, ordered_quantity, bought_quantity,
        received_quantity, purchaser_amount, store_amount, cash_entry_id, reviewed_by) VALUES ($1, $2, $3, $4, 'ADJUSTED', 10, 2, 1, 10, 5, $5, $6)`,
    [r, BRANCH, order.id, order.line, adj, ids.Manager]);
    await runtime.query(`INSERT INTO purchaser_money_request (branch_id, actor_id, request_key, request_hash, action, result_id) VALUES ($1, $2, 'k1', $3, 'ADVANCE', $4)`,
      [BRANCH, ids.Manager, HASH, e]);
    for (const [table, where] of [['purchaser_cash_entry', `id = '${e}'`], ['purchaser_settlement', `id = '${s}'`],
      ['purchaser_match_review', `id = '${r}'`], ['purchaser_money_request', `result_id = '${e}'`]] as const) {
      const column = table === 'purchaser_money_request' ? 'request_key' : 'id';
      const value = table === 'purchaser_money_request' ? `'k2'` : 'id';
      for (const sql of [`UPDATE ${table} SET ${column} = ${value} WHERE ${where}`, `DELETE FROM ${table} WHERE ${where}`, `TRUNCATE ${table} CASCADE`]) {
        await expect(runtime.query(sql)).rejects.toThrow(/permission denied/);
        await expect(admin.query(sql)).rejects.toThrow(/never deleted and their history is never changed/);
      }
    }
    await expect(runtime.query(`UPDATE purchaser_account SET branch_id = 'b2' WHERE purchaser_id = $1`, [ids.Aslam])).rejects.toThrow(/permission denied/);
    await expect(admin.query(`UPDATE purchaser_account SET branch_id = 'b2' WHERE purchaser_id = $1`, [ids.Aslam])).rejects.toThrow(/only bumps its live_version/);
    await runtime.query(`UPDATE purchaser_account SET live_version = live_version + 1 WHERE purchaser_id = $1`, [ids.Aslam]);
    await expect(runtime.query(`UPDATE purchaser_account SET live_version = 0 WHERE purchaser_id = $1`, [ids.Aslam])).rejects.toThrow(/only bumps its live_version/);
    await expect(runtime.query(`DELETE FROM purchaser_account WHERE purchaser_id = $1`, [ids.Aslam])).rejects.toThrow(/permission denied/);
    await expect(admin.query(`DELETE FROM purchaser_account WHERE purchaser_id = $1`, [ids.Aslam])).rejects.toThrow(/never deleted/);
    await expect(account(ids.Keeper!)).rejects.toThrow(/belongs to a Purchaser of its branch/);
    await expect(runtime.query(`INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, reason, recorded_by, origin)
      VALUES ($1, $2, $3, 'EXPENSE', -1, ${TODAY}, 'fare', $3, 'MIGRATION')`, [randomUUID(), BRANCH, ids.Aslam])).rejects.toThrow(/permission denied/);
  });

  it('Inventory SQL contract 5b-SQL (B-2): read-only, schema-bound, EXECUTE for the runtime role only, same figures as 5b', async () => {
    const fns = (await admin.query(`SELECT p.oid::regprocedure::text AS sig, p.provolatile, p.prosecdef, p.prosqlbody IS NOT NULL AS atomic,
        has_function_privilege($2, p.oid, 'EXECUTE') AS runtime_can,
        EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_can, p.proacl IS NULL AS default_acl
      FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.proname IN ('inventory_po_line_received', 'inventory_po_line_details')
      ORDER BY 1`, [schema, role])).rows;
    expect(fns.map(f => f.sig)).toEqual(['inventory_po_line_details(text,uuid[])', 'inventory_po_line_received(text,date,date)']);
    for (const f of fns) expect(f).toMatchObject({ provolatile: 's', prosecdef: false, atomic: true, runtime_can: true, public_can: false, default_acl: false });
    const order = await po(ids.Aslam!);
    const figures = (await runtime.query(`SELECT purchase_order_line_id, ordered_quantity::text AS ordered, received_quantity::text AS received,
        received_value::text AS value FROM inventory_po_line_received($1, ${TODAY} - 5, ${TODAY} - 5) WHERE purchase_order_id = $2`, [BRANCH, order.id])).rows;
    const labels = (await runtime.query(`SELECT purchase_order_line_id, item_name, pack_label, supplier_name FROM inventory_po_line_details($1, $2::uuid[])`,
      [BRANCH, [order.line]])).rows;
    const five = (await receivedByPoLines(runtime, BRANCH, [order.id]))[0]!;
    expect(figures).toEqual([{ purchase_order_line_id: order.line, ordered: five.ordered_quantity, received: five.received_quantity, value: five.received_value }]);
    expect(labels).toEqual([{ purchase_order_line_id: order.line, item_name: five.item_name, pack_label: five.pack_label, supplier_name: five.supplier_name }]);
    expect((await runtime.query(`SELECT count(*)::int AS n FROM inventory_po_line_received('other-branch', ${TODAY} - 5, ${TODAY} - 5)`)).rows[0].n).toBe(0);
    expect((await runtime.query(`SELECT count(*)::int AS n FROM inventory_po_line_details('other-branch', $1::uuid[])`, [[order.line]])).rows[0].n).toBe(0);
  });

  it('as the runtime role: advances, expenses and drawer links (14.1 item 2; PKQ-15, PKQ-83)', async () => {
    const advance = (by: string, to: string, source = 'HAND', extra: Partial<Entry> = {}) =>
      entry(runtime, { kind: 'ADVANCE', purchaser: to, amount: '500', by, source, ...extra });
    await expect(advance(ids.Aslam!, ids.Aslam!)).rejects.toThrow(/A Purchaser never records/);
    await expect(advance(ids.Bilal!, ids.Aslam!)).rejects.toThrow(/A Purchaser never records/);
    await expect(entry(runtime, { kind: 'ADJUSTMENT', purchaser: ids.Aslam!, amount: '5', by: ids.Bilal!, reason: 'self help' })).rejects.toThrow(/A Purchaser never records/);
    await expect(entry(runtime, { kind: 'RETURNED', purchaser: ids.Aslam!, amount: '-5', by: ids.Bilal!, settlement: randomUUID() })).rejects.toThrow(/A Purchaser never records/);
    await expect(advance(ids.Manager!, ids.Idle!)).rejects.toThrow(/only to an active Purchaser/);
    await expect(advance(ids.Manager!, ids.Former!)).rejects.toThrow(/only to an active Purchaser/);
    await expect(advance(ids.Cashier!, ids.Aslam!)).rejects.toThrow(/hand advance is given by an Owner or Manager/);
    await expect(advance(ids.Keeper!, ids.Aslam!)).rejects.toThrow(/hand advance is given by an Owner or Manager/);
    // Drawer: the CASH_OUT of the giver, at the amount, keyed pur-adv-<this entry id>.
    const id = randomUUID();
    await expect(advance(ids.Keeper!, ids.Aslam!, 'POS_DRAWER', { id, posCash: await cashOut(ids.Keeper!, '-500', `pur-adv-${id}`) }))
      .rejects.toThrow(/hand advance is given by an Owner or Manager/);
    const drawerRefused = /CASH_OUT of the giver's own shift written for this entry, at its amount/;
    await expect(advance(ids.Cashier!, ids.Aslam!, 'POS_DRAWER', { id, posCash: await cashOut(ids.Cashier!, '-400', `pur-adv-${id}`) })).rejects.toThrow(drawerRefused);
    await expect(advance(ids.Cashier!, ids.Aslam!, 'POS_DRAWER', { id, posCash: await cashOut(ids.Manager!, '-500', `pur-adv-${id}`) })).rejects.toThrow(drawerRefused);
    await expect(advance(ids.Cashier!, ids.Aslam!, 'POS_DRAWER', { id, posCash: await cashOut(ids.Cashier!, '-500', `pur-adv-${randomUUID()}`) })).rejects.toThrow(drawerRefused);
    await expect(advance(ids.Cashier!, ids.Aslam!, 'POS_DRAWER', { id, posCash: await cashOut(ids.Cashier!, '-500', `cash-${id.slice(0, 8)}`) })).rejects.toThrow(drawerRefused);
    await expect(advance(ids.Cashier!, ids.Aslam!, 'POS_DRAWER', { id })).rejects.toThrow(drawerRefused);
    const ok = randomUUID();
    await advance(ids.Cashier!, ids.Aslam!, 'POS_DRAWER', { id: ok, posCash: await cashOut(ids.Cashier!, '-500', `pur-adv-${ok}`) });
    const stamped = (await admin.query(`SELECT recorded_role, entry_date = ${TODAY} AS today FROM purchaser_cash_entry WHERE id = $1`, [ok])).rows[0];
    expect(stamped).toEqual({ recorded_role: 'CASHIER', today: true });
    // Expenses: by the purchaser himself, today - 2 ... today.
    const expense = (by: string, dayOffset: number) => entry(runtime, { kind: 'EXPENSE', purchaser: ids.Aslam!, amount: '-30', by, reason: 'rickshaw fare', dayOffset });
    await expect(expense(ids.Manager!, 0)).rejects.toThrow(/purchaser_cash_entry_by_kind/);
    await expect(expense(ids.Aslam!, -3)).rejects.toThrow(/today - 2 to today/);
    await expect(expense(ids.Aslam!, 1)).rejects.toThrow(/today - 2 to today/);
    await expense(ids.Aslam!, -2);
  });

  it('as the runtime role: purchase entries at submit and cancel, checked at commit (14.1 item 2; R-100)', async () => {
    const order = await po(ids.Aslam!);
    const purchaseEntry = (c: Q, purchase: string, amount = '-10', kind = 'PURCHASE', by = ids.Aslam!) =>
      entry(c, { kind, purchaser: ids.Aslam!, amount, by, purchase });
    const credit = await draft(runtime, order, ids.Aslam!, 'CREDIT');
    await submit(runtime, credit);
    await expect(purchaseEntry(runtime, credit)).rejects.toThrow(/submitted cash purchase of this purchaser/);
    const open = await draft(runtime, order, ids.Aslam!);
    await expect(purchaseEntry(runtime, open)).rejects.toThrow(/submitted cash purchase of this purchaser/);
    await expect(inTx(async c => { await submit(c, open); await purchaseEntry(c, open, '-9'); })).rejects.toThrow(/for minus the total, on the purchase date/);
    await expect(inTx(async c => { await submit(c, open); await purchaseEntry(c, open); await purchaseEntry(c, open); }))
      .rejects.toThrow(/purchaser_cash_entry_one_purchase/);
    await expect(inTx(c => submit(c, open))).rejects.toThrow(/does not have exactly its cash entries/);
    await inTx(async c => { await submit(c, open); await purchaseEntry(c, open); });
    const cancel = (c: Q) => c.query(`UPDATE purchaser_purchase SET status = 'CANCELLED', cancelled_by = $2, cancel_reason = 'wrong shop' WHERE id = $1`,
      [open, ids.Manager]);
    await expect(inTx(c => cancel(c))).rejects.toThrow(/does not have exactly its cash entries/);
    await expect(purchaseEntry(runtime, open, '10', 'PURCHASE_CANCELLED', ids.Manager!)).rejects.toThrow(/gives back the PURCHASE entry of a cancelled purchase/);
    await inTx(async c => { await cancel(c); await purchaseEntry(c, open, '10', 'PURCHASE_CANCELLED', ids.Manager!); });
    const kinds = (await admin.query(`SELECT kind, amount::text, recorded_role FROM purchaser_cash_entry WHERE purchase_id = $1 ORDER BY created_at`, [open])).rows;
    expect(kinds).toEqual([{ kind: 'PURCHASE', amount: '-10.00', recorded_role: 'PURCHASER' }, { kind: 'PURCHASE_CANCELLED', amount: '10.00', recorded_role: 'MANAGER' }]);
  });

  it('as the runtime role: settlements, match reviews and live rows (14.1 item 2)', async () => {
    const current = await balance(ids.Aslam!);
    expect(Number(current)).toBeGreaterThan(0);
    const stale = (Number(current) + 1).toFixed(2);
    await expect(settlement(runtime, ids.Aslam!, stale, '1', '0', ids.Manager!)).rejects.toThrow(/balance before a settlement is the account balance/);
    await expect(settlement(runtime, ids.Aslam!, current, '1', '1', ids.Manager!)).rejects.toThrow(/purchaser_settlement_one_direction/);
    await expect(settlement(runtime, ids.Aslam!, current, '0', '1', ids.Manager!)).rejects.toThrow(/purchaser_settlement_within_balance/);
    await expect(settlement(runtime, ids.Aslam!, current, stale, '0', ids.Manager!)).rejects.toThrow(/purchaser_settlement_within_balance/);
    await expect(settlement(runtime, ids.Aslam!, current, '1', '0', ids.Bilal!)).rejects.toThrow(/not a Purchaser/);
    await expect(inTx(c => settlement(c, ids.Aslam!, current, '1', '0', ids.Manager!))).rejects.toThrow(/has no cash entry/);
    const s = randomUUID();
    await expect(inTx(async c => {
      await settlement(c, ids.Aslam!, current, '1', '0', ids.Manager!, s);
      await entry(c, { kind: 'RETURNED', purchaser: ids.Aslam!, amount: '-2', by: ids.Manager!, settlement: s });
    })).rejects.toThrow(/carries its settlement's amount, purchaser and settler/);
    // Reviews.
    const order = await po(ids.Aslam!);
    const review = (outcome: string, cashEntry: string | null, by = ids.Manager!) => runtime.query(
      `INSERT INTO purchaser_match_review (id, branch_id, purchase_order_id, purchase_order_line_id, outcome, ordered_quantity, bought_quantity,
         received_quantity, purchaser_amount, store_amount, cash_entry_id, reviewed_by) VALUES ($1, $2, $3, $4, $5, 10, 2, 1, 10, 5, $6, $7)`,
      [randomUUID(), BRANCH, order.id, order.line, outcome, cashEntry, by]);
    await expect(review('ADJUSTED', null)).rejects.toThrow(/purchaser_match_review_entry/);
    const others = randomUUID();
    await entry(runtime, { id: others, kind: 'ADJUSTMENT', purchaser: ids.Aslam!, amount: '-5', by: ids.Owner!, line: order.line, reason: 'short weight' });
    await expect(review('ADJUSTED', others)).rejects.toThrow(/links the reviewer's adjustment of this line/);
    await expect(review('ACCEPTED', null, ids.Aslam!)).rejects.toThrow(/not a Purchaser/);
    const other = await po(ids.Aslam!);
    await expect(runtime.query(`INSERT INTO purchaser_match_review (id, branch_id, purchase_order_id, purchase_order_line_id, outcome, ordered_quantity,
        bought_quantity, received_quantity, purchaser_amount, store_amount, reviewed_by) VALUES ($1, $2, $3, $4, 'ACCEPTED', 10, 2, 1, 10, 5, $5)`,
    [randomUUID(), BRANCH, other.id, order.line, ids.Manager])).rejects.toThrow(/line of a purchase order of its branch/);
    await review('ACCEPTED', null);
    // Live rows of the new types: exactly the contract keys, scalars, the right scope.
    let seq = 900_000;
    const live = (type: string, key: string, userId: string | null, permission: string, fields: Record<string, unknown>) => admin.query(
      `INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, user_id, location_ids, view_permission, live_version, seq, op, fields, home_node)
       VALUES ($1, $2, $3::text, $3::uuid, $4, '{}', $5, 1, $6, 'UPSERT', $7, 'n1')`, [BRANCH, type, key, userId, permission, seq += 1, JSON.stringify(fields)]);
    const acct = { purchaser_id: ids.Aslam, purchaser_name: 'Aslam', entry_count: 3, last_entry_at: null, live_version: 1 };
    await expect(live('PURCHASER_ACCOUNT', ids.Aslam!, ids.Aslam!, 'purchaser.account.view_all', { ...acct, balance: '1.00' })).rejects.toThrow(/exactly the fields of contract 10.1/);
    await expect(live('PURCHASER_ACCOUNT', ids.Aslam!, ids.Aslam!, 'purchaser.account.view_all', { ...acct, entry_count: [3] })).rejects.toThrow(/scalars only/);
    await expect(live('PURCHASER_ACCOUNT', ids.Aslam!, ids.Bilal!, 'purchaser.account.view_all', acct)).rejects.toThrow(/keyed and scoped by its purchaser/);
    await expect(live('PURCHASER_ACCOUNT', ids.Aslam!, null, 'purchaser.account.view_all', acct)).rejects.toThrow(/keyed and scoped by its purchaser|data_change_user_scope/);
    await live('PURCHASER_ACCOUNT', ids.Aslam!, ids.Aslam!, 'purchaser.account.view_all', acct);
    const match = { purchase_order_line_id: order.line, purchase_order_id: order.id, last_review_id: randomUUID(), live_version: 1 };
    await expect(live('PURCHASER_MATCH', order.line, ids.Aslam!, 'purchaser.match.view', match)).rejects.toThrow(/data_change_user_scope/);
    await expect(live('PURCHASER_MATCH', order.line, null, 'purchaser.match.view', { ...match, store_amount: '5.00' })).rejects.toThrow(/exactly the fields of contract 10.1/);
    await expect(live('PURCHASER_MATCH', order.line, null, 'purchaser.match.view', { ...match, last_review_id: { id: 1 } })).rejects.toThrow(/scalars only/);
    await expect(live('PURCHASER_MATCH', other.line, null, 'purchaser.match.view', match)).rejects.toThrow(/keyed by a reviewed purchase order line/);
    await live('PURCHASER_MATCH', order.line, null, 'purchaser.match.view', match);
  });

  it('two pool clients: settlements wait for each other and the second fails; an advance and a submit both commit (14.1 item 3)', async () => {
    const one = await runtime.connect();
    const two = await runtime.connect();
    try {
      const current = await balance(ids.Aslam!);
      const s1 = randomUUID();
      await one.query('BEGIN');
      await settlement(one, ids.Aslam!, current, '1', '0', ids.Manager!, s1);
      await entry(one, { kind: 'RETURNED', purchaser: ids.Aslam!, amount: '-1', by: ids.Manager!, settlement: s1 });
      await two.query('BEGIN');
      await two.query(`SET LOCAL lock_timeout = '5s'`);
      const second = settlement(two, ids.Aslam!, current, '1', '0', ids.Owner!).then(() => 'done', (e: Error) => e.message);
      await new Promise(r => setTimeout(r, 200));
      await one.query('COMMIT');
      expect(await second).toMatch(/balance before a settlement is the account balance/);
      await two.query('ROLLBACK');
      expect(await balance(ids.Aslam!)).toBe((Number(current) - 1).toFixed(2));

      const order = await po(ids.Bilal!);
      const purchase = await draft(runtime, order, ids.Bilal!);
      const start = Number(await balance(ids.Bilal!));
      await one.query('BEGIN');
      await entry(one, { kind: 'ADVANCE', purchaser: ids.Bilal!, amount: '200', by: ids.Manager!, source: 'HAND' });
      await two.query('BEGIN');
      await two.query(`SET LOCAL lock_timeout = '5s'`);
      await submit(two, purchase);
      const bought = entry(two, { kind: 'PURCHASE', purchaser: ids.Bilal!, amount: '-10', by: ids.Bilal!, purchase }).then(() => 'done', (e: Error) => e.message);
      await new Promise(r => setTimeout(r, 200));
      await one.query('COMMIT');
      expect(await bought).toBe('done');
      await two.query('COMMIT');
      expect(await balance(ids.Bilal!)).toBe((start + 200 - 10).toFixed(2));
    } finally {
      await one.query('ROLLBACK').catch(() => undefined);
      await two.query('ROLLBACK').catch(() => undefined);
      one.release();
      two.release();
    }
  });
});
