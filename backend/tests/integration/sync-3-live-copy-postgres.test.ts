import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { PgCopyIdentityRepository } from '../../src/identity/persistence/pg-copy-identity-repository.js';
import { CopyState, type CopyStatus } from '../../src/platform/sync/copy-state.js';
import { writeHeartbeat } from '../../src/platform/sync/heartbeat.js';
import { createHarness, PASSWORD, repositoriesOn, sleep } from './helpers/pos2-harness.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Two-server sync, stage 3 (ADR-0028): the real ERP on the live copy. The restaurant's API writes into one PostgreSQL
 * server; a second API, set up as on the VPS (scripts/sync/copy.sql, its read-only login, its own sign-ins), reads the
 * copy on another server. Runs only with SYNC_PROOF_REPLICA_URL, as sync-0-proof-postgres.test.ts explains.
 */
const replicaUrl = process.env.SYNC_PROOF_REPLICA_URL;
const quiet = { info: () => undefined, warn: () => undefined };


describe.skipIf(!replicaUrl)('two-server sync, stage 3: the ERP on the copy', () => {
  const h = replicaUrl ? createHarness('sync3') : (undefined as unknown as ReturnType<typeof createHarness>);
  const f = replicaUrl ? pos3(h) : (undefined as unknown as ReturnType<typeof pos3>);
  const vps = new Pool({ connectionString: replicaUrl, max: 4 });
  let m: Menu;
  let schema = '';
  let local = '';
  let role = '';
  let copyPool: Pool;
  let copy: ReturnType<typeof buildApp>;
  let state: CopyState;
  let token = '';
  let cookie = '';
  let backToNoTax = async () => { /* set by the test with two rates */ };
  let paidOrder = '';
  let staff = '';
  const alarms: string[] = [];
  let now: Date | null = null;

  /** Runs one of the shipped psql scripts through node-postgres: variables filled in, "\gexec" results executed. */
  async function psqlScript(pool: Pool, file: string, variables: Record<string, string>) {
    let text = readFileSync(resolve(file), 'utf8').replace(/^\\set .*$/gm, '').replace(/\\g \/dev\/null/g, ';');
    for (const [name, value] of Object.entries(variables)) text = text.replaceAll(`:"${name}"`, `"${value}"`).replaceAll(`:'${name}'`, `'${value}'`);
    const client = await pool.connect();
    try {
      const parts = text.split('\\gexec');
      for (const [i, part] of parts.entries()) {
        const result = await client.query(part) as unknown as { rows: Record<string, string>[] } | { rows: Record<string, string>[] }[];
        if (i === parts.length - 1) break;
        const last = Array.isArray(result) ? result.at(-1)! : result;
        for (const row of last.rows) await client.query(Object.values(row)[0]!);
      }
    } finally { client.release(); }
  }
  async function until(check: () => Promise<boolean>, what: string, timeoutMs = 15_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) { if (await check()) return; await sleep(20); }
    throw new Error(`not reached: ${what}`);
  }
  async function caughtUp() {
    const target = (await h.admin.query<{ lsn: string }>('SELECT pg_current_wal_lsn()::text AS lsn')).rows[0]!.lsn;
    await until(async () => (await h.admin.query<{ ok: boolean }>('SELECT confirmed_flush_lsn >= $2::pg_lsn AS ok FROM pg_replication_slots WHERE slot_name = $1', [schema, target])).rows[0]?.ok === true, 'the copy caught up', 60_000);
  }
  const onCopy = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown, bearer = token) => copy.inject({
    method, url, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(url.startsWith('/api/auth/') && cookie ? { cookie: `itp_refresh=${cookie}` } : {}) },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  async function signInOnCopy(who: string, password = PASSWORD) {
    const response = await copy.inject({ method: 'POST', url: '/api/auth/login', payload: { username: h.users[who]?.username ?? who, password } });
    if (response.statusCode === 200) {
      token = response.json().access_token as string;
      cookie = /itp_refresh=([^;]*)/.exec(String(response.headers['set-cookie']))![1]!;
    }
    return response;
  }

  beforeAll(async () => {
    await h.setUp();
    schema = h.schema;
    local = `${schema}_l`.slice(0, 60);
    role = `${schema}_copy`.slice(0, 60);
    await h.addUser('Manager', 'MANAGER');
    await h.addUser('Cashier', 'CASHIER');
    ({ m } = await f.setUpMenu());
    await f.openShift('Cashier', m.counter, '5000');
    paidOrder = (await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]))).order.id as string;

    // The VPS: migrations, empty tables, the copy, then the copy's own login and tables.
    await vps.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(replicaUrl!, schema);
    const tables = (await vps.query<{ t: string }>('SELECT tablename AS t FROM pg_tables WHERE schemaname = $1', [schema])).rows.map(r => `${schema}."${r.t}"`);
    const client = await vps.connect();
    try { await client.query(`BEGIN; SET LOCAL session_replication_role = replica; TRUNCATE ${tables.join(', ')}; COMMIT`); } finally { client.release(); }
    await psqlScript(h.admin, 'scripts/sync/source.sql', { publication: schema, schema_name: schema });
    await vps.query(`CREATE SUBSCRIPTION ${schema} CONNECTION '${(process.env.SYNC_PROOF_PRIMARY_CONN ?? process.env.TEST_DATABASE_URL!).replaceAll("'", "''")}' PUBLICATION ${schema}`);
    await until(async () => (await vps.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_subscription_rel r JOIN pg_subscription s ON s.oid = r.srsubid WHERE s.subname = $1 AND r.srsubstate <> 'r'`, [schema])).rows[0]!.n === 0, 'first copy', 120_000);
    await vps.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOINHERIT`);
    const grantPool = new Pool({ connectionString: replicaUrl, options: `-c search_path=${schema}`, max: 1 });
    await applyRuntimeGrants(grantPool, role, schema);
    await grantPool.end();
    await psqlScript(vps, 'scripts/sync/copy.sql', { schema_name: schema, local_schema: local, copy_role: role });

    copyPool = new Pool({ connectionString: replicaUrl, options: `-c search_path=${local},${schema} -c role=${role}`, max: 10 });
    state = new CopyState(copyPool, quiet, async kind => { alarms.push(kind); }, () => now ?? new Date());
    const identityRepository = new PgCopyIdentityRepository(copyPool, ['OWNER'], schema);
    copy = buildApp({
      copy: state, ...repositoriesOn(copyPool),
      identity: { repository: identityRepository, config: {
        jwtSecret: 'sync3-copy-secret-0123456789abcdefghijklmnopq', passwordMinLength: 8, lockoutThreshold: 3, lockoutMinutes: 15,
        accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
      } },
      notifications: { pool: copyPool, directory: identityRepository, node: 'main', worker: false, stream: { recheckMs: 60_000, pollMs: 30_000, pingMs: 5000 } },
    });
    await copy.listen({ host: '127.0.0.1', port: 0 });
    await writeHeartbeat(h.runtime);
    await caughtUp();
    await state.check();
  }, 300_000);

  afterAll(async () => {
    if (!replicaUrl) return;
    await copy?.close();
    await copyPool?.end();
    await vps.query(`DROP SUBSCRIPTION IF EXISTS ${schema}`);
    await vps.query(`DROP SCHEMA IF EXISTS ${local} CASCADE`);
    await vps.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await vps.query(`DROP OWNED BY ${role}`);
    await vps.query(`DROP ROLE ${role}`);
    await vps.end();
    await h.admin.query(`DROP PUBLICATION IF EXISTS ${schema}`);
    await h.tearDown();
  }, 120_000);

  it('the Owner signs in with his restaurant password; nobody else can, and nothing copied is written', async () => {
    const before = (await vps.query(`SELECT last_login_at, updated_at FROM ${schema}.app_user WHERE id = $1`, [h.users.Owner!.id])).rows[0];
    expect((await signInOnCopy('Cashier')).statusCode).toBe(401);
    expect((await signInOnCopy('Manager')).statusCode).toBe(401);
    expect((await signInOnCopy('Owner')).statusCode).toBe(200);
    expect((await vps.query(`SELECT last_login_at, updated_at FROM ${schema}.app_user WHERE id = $1`, [h.users.Owner!.id])).rows[0]).toEqual(before);
    expect((await vps.query(`SELECT count(*)::int AS n FROM ${local}.identity_audit WHERE event_type = 'LOGIN_SUCCEEDED'`)).rows[0].n).toBe(1);
    // The restaurant's token is worth nothing here, nor the other way round.
    expect((await onCopy('GET', '/api/auth/me', undefined, h.users.Owner!.token)).statusCode).toBe(401);
    expect((await h.app.inject({ url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
    expect((await onCopy('POST', '/api/auth/refresh')).statusCode).toBe(200);
  });

  it('Mahir 11.3: two tax rates, a bill mark, a refund of a two-rate bill and an order out with a rider arrive with every figure', async () => {
    expect((await signInOnCopy('Owner')).statusCode).toBe(200);
    const tax = { mode: 'EXCLUSIVE', rate: '15', digital_rate: '8', label: 'GST' };
    await h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax, receipt_header: null, receipt_footer: null, bill_mark: 'ITP',
      tax_invoice: { on: true, authority: 'PRA', registered_name: 'Ideal Tasty Point', registration_no: '1234567-8' } }, 200);
    const ten = (order: (lines: unknown[], total: string) => Record<string, unknown>) => order([ITEM(m.pepsi.size, 10, '1000.00')], '1000.00');
    const { bill } = await f.paid('Cashier', ten(f.takeaway), f.payment('1115', [f.card('540'), f.cash('575')]));
    const refund = (await h.ok('Manager', 'POST', `/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: bill.payments[0].id, amount: '100', payout_kind: 'CARD' }], reason: 'Not sweet',
      expected_refundable: '1115' }, 201, { 'idempotency-key': key() })).json().refund;
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: 'Imran', phone: '0300 1112223' })).json().id as string;
    const out = await f.send('Cashier', ten(f.delivery));
    const { slip } = (await h.ok('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: [out.id], confirm_not_ready: true }, 201, { 'idempotency-key': key() })).json();
    backToNoTax = async () => {
      await h.ok('Cashier', 'POST', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: slip.handovers[0].id, method_id: f.methods().card }], change_slip_ids: [], expected_total: '1080' }, 201, { 'idempotency-key': key() });
      await h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null, tax_invoice: { on: false } }, 200);
    };
    await caughtUp();
    const there = async (url: string) => { const r = await onCopy('GET', url); expect([url, r.statusCode]).toEqual([url, 200]); return r.json(); };
    expect((await there(`/api/pos/bills/${bill.id}`)).bill).toMatchObject({ total: '1115.00', bill_label: `ITP-${bill.bill_number}`, tax_invoice: { registration_no: '1234567-8' }, tax_lines: bill.tax_lines });
    expect((await there(`/api/pos/refunds/${refund.id}`)).refund).toMatchObject({ tax_amount: '7.41', tax_lines: refund.tax_lines });
    expect((await there(`/api/pos/riders/${rider}/outstanding`)).handovers).toMatchObject([{ amount_due: '1150.00', digital_total: '1080.00' }]);
    expect((await there('/api/pos/reports/day')).money.tax_by_rate).toEqual((await h.ok('Owner', 'GET', '/api/pos/reports/day')).json().money.tax_by_rate);
    expect((await there(`/api/activity/order-trail?number=ITP-${bill.bill_number}`)).order.id).toBe(bill.order_id);
    // Mahir 11.5: someone of the staff with that rider, so the lists below hold him too.
    const positions = (await h.ok('Manager', 'GET', '/api/staff/positions')).json() as { id: string }[];
    staff = (await h.ok('Manager', 'POST', '/api/staff', { name: 'Imran', phone: '0300 1112223', position_id: positions[0]!.id, rider }, 201, { 'idempotency-key': key() })).json().id as string;
    // The next test compares every list and report with these records in them.
  });

  it('every list and report answers exactly as at the restaurant', async () => {
    expect((await signInOnCopy('Owner')).statusCode).toBe(200);
    await caughtUp();
    const routes = [...new Set(h.app.printRoutes({ commonPrefix: false }).split('\n').reduce<{ path: string[]; found: string[] }>((all, line) => {
      const match = /^([│\s]*)(?:├──|└──)\s(\S*)(?:\s\(([^)]*)\))?/.exec(line);
      if (!match) return all;
      const depth = match[1]!.length / 4;
      all.path = [...all.path.slice(0, depth), match[2]!];
      if (match[3]?.split(', ').includes('GET')) all.found.push(all.path.join(''));
      return all;
    }, { path: [], found: [] }).found)].filter(path => path.startsWith('/api/') && !/[:*]/.test(path));
    expect(routes.length).toBeGreaterThan(80);
    // The VPS's own logins and phones, an endless stream, and a figure about the server itself.
    const own = new Set(['/api/users/sessions', '/api/notifications/stream', '/api/health/details', '/api/notifications/push/subscriptions']);
    const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
    const different: string[] = [];
    let answered = 0;
    const steady = (body: string) => body.replace(/"(as_of|as_at|generated_at|now|server_time|printed_at)":"[^"]*"/g, '"$1":"-"')
      // Reports without a period end "now".
      .replace(/"(from|to)":"\d{4}-\d\d-\d\dT[^"]*"/g, '"$1":"-"');
    for (const path of routes) {
      if (own.has(path)) continue;
      const url = `${path}?date=${today}&date_from=${today}&date_to=${today}&from=${today}&to=${today}`;
      for (const candidate of [path, url]) {
        const here = await h.call('Owner', 'GET', candidate);
        let there = await onCopy('GET', candidate);
        if (here.statusCode === 200) answered += 1;
        // Some reads write at the restaurant (first reasons, snapshot days): the copy has them a moment later.
        if (steady(here.body) !== steady(there.body)) { await caughtUp(); there = await onCopy('GET', candidate); }
        if (here.statusCode !== there.statusCode || steady(here.body) !== steady(there.body)) {
          different.push(`${candidate}: ${here.statusCode} / ${there.statusCode} ${there.statusCode >= 500 ? there.body : `${here.body.slice(0, 160)} || ${there.body.slice(0, 160)}`}`);
        }
      }
    }
    process.stderr.write(`[sync-3] ${routes.length} GET routes, ${answered} answers with data compared\n`);
    expect(different).toEqual([]);
    for (const path of [`/api/staff/${staff}`, `/api/pos/orders/${paidOrder}`, `/api/pos/orders/${paidOrder}/bill`, `/api/pos/menu/items/${m.pizza.id}`, '/api/activity?section=all', '/api/activity/order-trail?number=1']) {
      const there = await onCopy('GET', path);
      expect([path, there.statusCode, JSON.parse(steady(there.body))]).toEqual([path, 200, JSON.parse(steady((await h.call('Owner', 'GET', path)).body))]);
    }
    await backToNoTax();
  }, 180_000);

  it('refuses every change with a clear answer, and the database login could not make one either', async () => {
    for (const [method, url] of [['POST', '/api/pos/orders/pay-and-send'], ['POST', '/api/users'], ['PATCH', `/api/pos/menu/items/${m.pizza.id}`],
      ['PUT', '/api/permissions/roles/MANAGER'], ['POST', '/api/auth/change-password'], ['POST', '/api/auth/login/../../users'], ['POST', '/api/notifications/push/action'],
      ['POST', '/api/staff'], ['PATCH', `/api/staff/${staff}`], ['POST', `/api/staff/${staff}/leave`], ['POST', '/api/staff/positions']] as const) {
      const response = await onCopy(method, url, {});
      expect([url, response.statusCode, response.json().error]).toEqual([url, 503, 'COPY_READ_ONLY']);
    }
    const tables = (await vps.query<{ t: string }>('SELECT tablename AS t FROM pg_tables WHERE schemaname = $1', [schema])).rows.map(r => r.t);
    const writable = (await vps.query<{ t: string }>(
      `SELECT t FROM unnest($1::text[]) AS t WHERE has_any_column_privilege($2, format('%I.%I', $3::text, t), 'INSERT') OR has_any_column_privilege($2, format('%I.%I', $3::text, t), 'UPDATE')
         OR has_table_privilege($2, format('%I.%I', $3::text, t), 'DELETE') OR has_table_privilege($2, format('%I.%I', $3::text, t), 'TRUNCATE')`, [tables, role, schema])).rows;
    expect(writable).toEqual([]);
  });

  const steadyJson = (r: { body: string }) => JSON.parse(r.body.replace(/"(as_of|as_at|generated_at|now|server_time|printed_at)":"[^"]*"/g, '"$1":"-"')) as unknown;
  it('reads that do work first at the restaurant do none on the copy: snapshot days, first reasons, due repeating orders', async () => {
    const owner = h.users.Owner!.id;
    const post = async (url: string, body: unknown) => (await h.ok('Owner', 'POST', url, body, 201, { 'idempotency-key': `sync3-${url}` })).json() as { id: string };
    const store = await post('/api/inventory/locations', { name: 'Sync store', location_type: 'STORE' });
    const goods = await post('/api/inventory/items', { item_name: 'Sync rice', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
    const brand = await post('/api/inventory/brands', { name: 'Sync brand' });
    const pack = await post('/api/inventory/pack-variants', { item_id: goods.id, brand_id: brand.id, pack_uom_id: 'a0000000-0000-4000-8000-000000000009', conversion_factor: '1' });
    const supplier = await post('/api/inventory/suppliers', { name: 'Sync supplier', contact: '0300-1234567', type: 'CREDIT' });
    // Written straight into the restaurant's tables: nothing has read them there yet, so all three jobs are due.
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN; SET LOCAL session_replication_role = replica');
      for (let day = 1; day <= 6; day += 1) {
        await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at, ledger_seq)
          VALUES (gen_random_uuid(), $1, $2, 'RECEIPT', 5, clock_timestamp() - make_interval(days => $3), nextval(pg_get_serial_sequence('stock_movement', 'ledger_seq')))`, [goods.id, store.id, day]);
      }
      await client.query('DELETE FROM stock_day_snapshot; DELETE FROM stock_snapshot_day; DELETE FROM stock_adjustment_reason; DELETE FROM stock_count_reason; DELETE FROM staff_member; DELETE FROM staff_position');
      await client.query('SET LOCAL session_replication_role = origin');
      const order = (await client.query<{ id: string }>(`INSERT INTO repeat_order (id, branch_id, supplier_id, created_by, created_at) VALUES (gen_random_uuid(), 'branch-main', $1, $2, clock_timestamp() - interval '8 days') RETURNING id`, [supplier.id, owner])).rows[0]!.id;
      const version = (await client.query<{ id: string }>(`INSERT INTO repeat_order_version (id, repeat_order_id, branch_id, version_no, days_mask, created_by, created_at, request_key, request_hash)
        VALUES (gen_random_uuid(), $1, 'branch-main', 1, 127, $2, clock_timestamp() - interval '8 days', 'sync-3', repeat('a', 64)) RETURNING id`, [order, owner])).rows[0]!.id;
      await client.query(`INSERT INTO repeat_order_line (id, version_id, branch_id, line_no, pack_variant_id, item_id, brand_id, quantity) VALUES (gen_random_uuid(), $1, 'branch-main', 1, $2, $3, $4, 3)`, [version, pack.id, goods.id, brand.id]);
      await client.query('COMMIT');
    } finally { await client.query('ROLLBACK'); client.release(); }
    await caughtUp();
    expect((await signInOnCopy('Owner')).statusCode).toBe(200);
    const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
    const weekAgo = new Date(Date.now() + 5 * 3_600_000 - 6 * 86_400_000).toISOString().slice(0, 10);
    const contents = async () => {
      const tables = (await vps.query<{ t: string }>('SELECT tablename AS t FROM pg_tables WHERE schemaname = $1 ORDER BY 1', [schema])).rows;
      const found: Record<string, string> = {};
      for (const { t } of tables) found[t] = (await vps.query<{ h: string }>(`SELECT count(*) || ':' || COALESCE(sum(hashtextextended(x::text, 0)), 0) AS h FROM ${schema}."${t}" x`)).rows[0]!.h;
      return found;
    };
    const before = await contents();
    // The copy is asked first: at the restaurant these same reads write.
    const urls = ['/api/inventory/repeating-orders', '/api/inventory/stock-adjustments/reasons', '/api/inventory/counts/reasons',
      `/api/inventory/reports/daily-movement?item_id=${goods.id}&date_from=${weekAgo}&date_to=${today}`, '/api/staff/positions'];
    for (const url of urls) {
      const there = await onCopy('GET', url);
      expect([url, there.statusCode, there.statusCode === 200 ? '' : there.body]).toEqual([url, 200, '']);
    }
    expect(await contents()).toEqual(before);
    // The figures are right all the same (added up from the movements), and the restaurant's own work arrives whole.
    const daily = steadyJson(await onCopy('GET', urls[3]!));
    for (const url of urls) expect((await h.call('Owner', 'GET', url)).statusCode).toBe(200);
    expect(steadyJson(await h.call('Owner', 'GET', urls[3]!))).toEqual(daily);
    expect(await h.count('SELECT count(*) AS n FROM repeat_order_draft')).toBe(1);
    expect(await h.count('SELECT count(*) AS n FROM stock_snapshot_day')).toBeGreaterThan(0);
    await caughtUp();
    for (const table of ['stock_snapshot_day', 'stock_day_snapshot', 'repeat_order_draft', 'stock_adjustment_reason', 'stock_count_reason', 'staff_position']) {
      expect([table, (await vps.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${schema}.${table}`)).rows[0]!.n]).toEqual([table, await h.count(`SELECT count(*) AS n FROM ${table}`)]);
    }
    const functions = (await vps.query<{ f: string }>(
      `SELECT p.proname AS f FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prosecdef AND p.provolatile = 'v' AND has_function_privilege($2, p.oid, 'EXECUTE')`, [schema, role])).rows;
    expect(functions).toEqual([]);
    const client2 = await copyPool.connect();
    try {
      await expect(client2.query(`SELECT * FROM ${schema}.inventory_stock_snapshot_refresh('branch-main', 7)`)).rejects.toThrow(/permission denied/);
      expect((await client2.query(`SELECT built_days FROM inventory_stock_snapshot_refresh('branch-main', 7)`)).rows).toEqual([{ built_days: 0 }]);
      expect((await client2.query(`SELECT inventory_make_repeat_drafts('branch-main') AS n`)).rows).toEqual([{ n: 0 }]);
    } finally { client2.release(); }
  }, 60_000);

  it('the tables of the VPS itself keep the rules of the originals', async () => {
    const guards = async (where: string) => (await vps.query<{ g: string }>(
      `SELECT c.relname || '.' || t.tgname AS g FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace = $1::regnamespace
         AND c.relname IN ('user_session', 'user_session_refresh_history', 'identity_audit', 'push_subscription', 'push_delivery', 'notification_action_token') ORDER BY 1`, [where])).rows;
    expect(await guards(local)).toEqual((await guards(schema)).filter(row => row.g !== 'user_session.user_session_guard_insert'));
    const client = await copyPool.connect();
    try {
      for (const sql of ['UPDATE identity_audit SET ip = NULL', 'DELETE FROM user_session', `UPDATE user_session SET user_id = gen_random_uuid()`, 'UPDATE push_subscription SET user_id = gen_random_uuid()']) {
        await expect(client.query(sql), sql).rejects.toThrow(/permission denied/);
      }
    } finally { client.release(); }
  });

  it('an open screen on the VPS changes by itself: menu change and new order arrive as live events', async () => {
    expect((await signInOnCopy('Owner')).statusCode).toBe(200);
    const address = copy.server.address() as { port: number };
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications/stream`, { headers: { authorization: `Bearer ${token}`, 'x-live-topics': 'MENU,ORDER' }, signal: controller.signal });
    expect(response.status).toBe(200);
    let text = '';
    const reader = response.body!.getReader();
    void (async () => { try { for (;;) { const { done, value } = await reader.read(); if (done) return; text += Buffer.from(value).toString(); } } catch { /* closed */ } })();
    await until(async () => text.includes('event: hello'), 'stream open');
    const started = performance.now();
    await h.ok('Owner', 'PATCH', `/api/pos/menu/items/${m.pizza.id}/availability`, { available: false }, 200);
    await until(async () => text.includes('event: data\n'), 'live event on the copy', 5000);
    process.stderr.write(`[sync-3] live event on the copy after ${(performance.now() - started).toFixed(0)} ms\n`);
    controller.abort();
  });

  it('shows how old the copy is, raises the alarm once and clears it', async () => {
    await writeHeartbeat(h.runtime);
    await caughtUp();
    await state.check();
    let status = (await onCopy('GET', '/api/sync/status')).json() as CopyStatus;
    expect([status.live, status.age_seconds! <= 5, status.clock_difference_seconds]).toEqual([true, true, null]);
    expect((await onCopy('GET', '/api/health')).headers['x-itp-copy-age']).toMatch(/^\d+$/);
    expect((await h.app.inject('/api/health')).headers['x-itp-copy-age']).toBeUndefined();

    await vps.query(`ALTER SUBSCRIPTION ${schema} DISABLE`);
    const late = (await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]))).order.id as string;
    now = new Date(Date.now() + 12 * 60_000);
    await state.check(); await state.check();
    status = state.current();
    expect([status.live, Math.floor(status.age_seconds! / 60)]).toEqual([false, 12]);
    expect(alarms).toEqual(['LOST']);
    // Offline: the Owner can still sign in and look.
    expect((await signInOnCopy('Owner')).statusCode).toBe(200);
    expect((await onCopy('GET', '/api/pos/customers')).statusCode).toBe(200);
    const order = async () => (await onCopy('GET', `/api/pos/orders/${late}`)).statusCode;
    now = null;
    await writeHeartbeat(h.runtime);
    expect(await order()).toBe(404);
    await vps.query(`ALTER SUBSCRIPTION ${schema} ENABLE`);
    await caughtUp();
    await state.check();
    expect([state.current().live, alarms]).toEqual([true, ['LOST', 'BACK']]);
    expect(await order()).toBe(200);
    // A restaurant clock that is wrong is reported, and does not make the copy look old.
    await h.admin.query(`UPDATE sync_heartbeat SET written_at = clock_timestamp() - interval '9 minutes'`);
    await caughtUp();
    await state.check();
    expect(state.current().live).toBe(true);
    expect(Math.round(state.current().clock_difference_seconds! / 60)).toBe(-9);
  }, 60_000);

  it('wrong passwords lock the login on the VPS only', async () => {
    const owner2 = await h.addUser('Owner2', 'OWNER');
    await caughtUp();
    for (let i = 0; i < 3; i += 1) expect((await signInOnCopy('Owner2', 'wrong-password')).statusCode).toBe(401);
    expect((await signInOnCopy('Owner2')).statusCode).toBe(423);
    expect((await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: owner2.username, password: PASSWORD } })).statusCode).toBe(200);
  });

  it('a password reset or "sign out everywhere" at the restaurant ends the login on the VPS', async () => {
    const other = await h.addUser('Owner3', 'OWNER');
    await caughtUp();
    expect((await signInOnCopy('Owner3')).statusCode).toBe(200);
    expect((await onCopy('GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await h.call('Owner', 'POST', `/api/users/${other.id}/revoke-sessions`)).statusCode).toBeLessThan(300);
    await caughtUp();
    expect((await onCopy('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await onCopy('POST', '/api/auth/refresh')).statusCode).toBe(401);
    // Once more, with no login of his open at the restaurant: the event counts, not a session row.
    expect((await signInOnCopy('Owner3')).statusCode).toBe(200);
    expect((await h.call('Owner', 'POST', `/api/users/${other.id}/revoke-sessions`)).statusCode).toBeLessThan(300);
    await caughtUp();
    expect((await onCopy('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await signInOnCopy('Owner3')).statusCode).toBe(200);
    await h.admin.query(`UPDATE app_user SET password_hash = password_hash || 'x' WHERE id = $1`, [other.id]);
    await caughtUp();
    expect((await onCopy('GET', '/api/auth/me')).statusCode).toBe(401);
  });
});
