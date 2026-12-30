import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, sleep } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Two-server sync, stage 0: the proof (docs/engineering/sync-0-proof.md, ADR-0028).
 * The real API writes a business day into the "restaurant" database; PostgreSQL
 * logical replication copies it to a second server, the "VPS".
 *
 * Runs only when SYNC_PROOF_REPLICA_URL is set (a superuser on a SECOND, empty
 * PostgreSQL server). TEST_DATABASE_URL is the restaurant server and needs
 * wal_level=logical. SYNC_PROOF_PRIMARY_CONN: how the replica server reaches the
 * restaurant server, when that differs from TEST_DATABASE_URL (Docker).
 * SYNC_PROOF_ORDERS: orders per part (default 300).
 */
const replicaUrl = process.env.SYNC_PROOF_REPLICA_URL;
const ORDERS = Number(process.env.SYNC_PROOF_ORDERS ?? 300);
const CASHIERS = ['Cashier', 'Cashier2', 'Cashier3'] as const;
const say = (line: string) => process.stderr.write(`[sync-0] ${line}\n`);

describe.skipIf(!replicaUrl)('two-server sync, stage 0 proof', () => {
  const h = replicaUrl ? createHarness('sync0') : (undefined as unknown as ReturnType<typeof createHarness>);
  const f = replicaUrl ? pos3(h) : (undefined as unknown as ReturnType<typeof pos3>);
  const replica = new Pool({ connectionString: replicaUrl, max: 4 });
  replica.on('error', () => { /* the replica server may be stopped on purpose during the proof */ });
  let m: Menu;
  const name = () => h.schema;

  /** One replica query, retried while that server is down. */
  async function onReplica<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
    for (let attempt = 0; ; attempt += 1) {
      try { return (await replica.query<T>(sql, params)).rows; } catch (error) {
        if (attempt >= 100) throw error;
        await sleep(200);
      }
    }
  }
  async function tables(): Promise<string[]> {
    return (await h.admin.query<{ tablename: string }>('SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY 1', [name()])).rows.map(r => r.tablename);
  }
  const digest = (table: string) => `SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '|' ORDER BY x::text COLLATE "C")), '') AS sum FROM "${name()}"."${table}" x`;
  async function differences() {
    const different: string[] = [];
    let rows = 0;
    for (const table of await tables()) {
      const here = (await h.admin.query<{ n: number; sum: string }>(digest(table))).rows[0]!;
      const there = (await onReplica<{ n: number; sum: string }>(digest(table)))[0]!;
      rows += here.n;
      if (here.n !== there.n || here.sum !== there.sum) different.push(`${table}: ${here.n} / ${there.n}`);
    }
    return { different, rows };
  }
  /** Waits until the replica confirmed everything written so far; returns the wait in ms. */
  async function caughtUp(timeoutMs = 120_000) {
    const target = (await h.admin.query<{ lsn: string }>('SELECT pg_current_wal_lsn()::text AS lsn')).rows[0]!.lsn;
    const started = performance.now();
    for (;;) {
      const done = (await h.admin.query<{ ok: boolean }>('SELECT confirmed_flush_lsn >= $2::pg_lsn AS ok FROM pg_replication_slots WHERE slot_name = $1', [name(), target])).rows[0]?.ok;
      if (done) return performance.now() - started;
      if (performance.now() - started > timeoutMs) throw new Error('the replica did not catch up');
      await sleep(20);
    }
  }
  const counterOf = (i: number) => [m.counter, m.counter2, m.counter3][i % 3]!;
  /** n orders by three cashiers at the same time: paid by cash + card, cash only, or sent and paid later. */
  async function businessOrders(n: number) {
    await Promise.all(CASHIERS.map(async (who, c) => {
      for (let i = c; i < n; i += 3) {
        const kind = Math.floor(i / 3) % 3;
        if (kind === 0) await f.paid(who, f.takeaway(f.seventeen(), '1700.00', counterOf(c)), f.payment('1700.00', [f.card('700.00', '4321'), f.cash('1000.00')]));
        else if (kind === 1) await f.paid(who, f.takeaway(f.burger(2), '1700.00', counterOf(c)), f.payment('1700.00', [f.cash('1700.00', '2000.00')]));
        else {
          const order = await f.send(who, f.takeaway(f.burger(), '850.00', counterOf(c)));
          const paid = await f.payLater(who, order.id, f.payment('850.00', [f.cash('850.00')]), key());
          expect(paid.statusCode).toBe(201);
        }
      }
    }));
  }
  const halfBills = `SELECT count(*)::int AS n FROM "SCHEMA".pos_bill b
    WHERE b.total IS DISTINCT FROM (SELECT sum(p.amount) FROM "SCHEMA".pos_payment p WHERE p.bill_id = b.id)`;

  beforeAll(async () => {
    await h.setUp();
    for (const who of CASHIERS) await h.addUser(who, 'CASHIER');
    ({ m } = await f.setUpMenu());
    for (const [i, who] of CASHIERS.entries()) await f.openShift(who, counterOf(i), '5000');
  }, 300_000);

  afterAll(async () => {
    if (!replicaUrl) return;
    await onReplica(`DROP SUBSCRIPTION IF EXISTS ${name()}`);
    await onReplica(`DROP SCHEMA IF EXISTS ${name()} CASCADE`);
    await replica.end();
    await h.admin.query(`DROP PUBLICATION IF EXISTS ${name()}`);
    await h.tearDown();
  }, 120_000);

  it('first full copy: the migrations build the schema, their seed rows are emptied, then every table is copied', async () => {
    await onReplica(`CREATE SCHEMA ${name()}`);
    await runAuthoritativeMigrate(replicaUrl!, name());
    // The migrations insert rows themselves (permissions, units, ...). They must go, or the copy stops with duplicate keys.
    const client = await replica.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(`TRUNCATE ${(await tables()).map(t => `"${name()}"."${t}"`).join(', ')}`);
      await client.query('COMMIT');
    } finally { client.release(); }
    await h.admin.query(`CREATE PUBLICATION ${name()} FOR TABLES IN SCHEMA ${name()}`);
    const conn = process.env.SYNC_PROOF_PRIMARY_CONN ?? process.env.TEST_DATABASE_URL!;
    const started = performance.now();
    await onReplica(`CREATE SUBSCRIPTION ${name()} CONNECTION '${conn.replaceAll("'", "''")}' PUBLICATION ${name()}`);
    for (;;) {
      const left = (await onReplica<{ n: number }>(`SELECT count(*)::int AS n FROM pg_subscription_rel r JOIN pg_subscription s ON s.oid = r.srsubid
        WHERE s.subname = $1 AND r.srsubstate <> 'r'`, [name()]))[0]!.n;
      if (left === 0) break;
      if (performance.now() - started > 180_000) throw new Error(`${left} tables not copied`);
      await sleep(200);
    }
    await caughtUp();
    const { different, rows } = await differences();
    say(`first copy: ${(await tables()).length} tables, ${rows} rows, ${((performance.now() - started) / 1000).toFixed(1)} s`);
    expect(different).toEqual([]);
  }, 300_000);

  it('live: one paid order reaches the replica in under 2 seconds (30 orders)', async () => {
    const times: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const result = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
      const started = performance.now();
      while ((await onReplica(`SELECT 1 FROM ${name()}.pos_order WHERE id = $1`, [result.order.id])).length === 0) await sleep(2);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    say(`live delay after the answer: p50 ${times[14]!.toFixed(0)} ms, p95 ${times[28]!.toFixed(0)} ms, max ${times[29]!.toFixed(0)} ms`);
    expect(times[28]!).toBeLessThan(2000);
  }, 60_000);

  it('a busy day while the line keeps dropping: nothing lost, nothing twice, never half a bill', async () => {
    const before = (await h.admin.query<{ lsn: string }>('SELECT pg_current_wal_lsn()::text AS lsn')).rows[0]!.lsn;
    let working = true;
    let drops = 0;
    let checks = 0;
    let half = 0;
    const dropper = (async () => {
      while (working) {
        await sleep(700);
        const cut = await h.admin.query('SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots WHERE slot_name = $1 AND active_pid IS NOT NULL', [name()]);
        drops += cut.rowCount ?? 0;
      }
    })();
    const watcher = (async () => {
      while (working) {
        half += (await onReplica<{ n: number }>(halfBills.replaceAll('SCHEMA', name())))[0]!.n;
        checks += 1;
        await sleep(50);
      }
    })();
    try { await businessOrders(ORDERS); } finally { working = false; }
    await Promise.all([dropper, watcher]);
    const wait = await caughtUp();
    const wal = Number((await h.admin.query<{ b: string }>('SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), $1::pg_lsn)::text AS b', [before])).rows[0]!.b);
    const { different, rows } = await differences();
    say(`busy day: ${ORDERS} orders, line dropped ${drops} times, ${checks} looks at the replica, half bills seen ${half}, caught up in ${(wait / 1000).toFixed(1)} s, ${rows} rows equal`);
    say(`change log per order: ${(wal / ORDERS / 1024).toFixed(0)} KB`);
    expect(drops).toBeGreaterThan(0);
    expect(half).toBe(0);
    expect(different).toEqual([]);
  }, 600_000);

  it('internet off: the restaurant works on; on again: equal by itself', async () => {
    await onReplica(`ALTER SUBSCRIPTION ${name()} DISABLE`);
    const seen = (await onReplica<{ n: number }>(`SELECT count(*)::int AS n FROM ${name()}.pos_order`))[0]!.n;
    await businessOrders(ORDERS);
    for (const who of CASHIERS) expect((await f.closeOwnShift(who))?.status).toBe('CLOSED');
    expect((await onReplica<{ n: number }>(`SELECT count(*)::int AS n FROM ${name()}.pos_order`))[0]!.n).toBe(seen);
    await onReplica(`ALTER SUBSCRIPTION ${name()} ENABLE`);
    const wait = await caughtUp();
    const { different } = await differences();
    const money = `SELECT count(*)::int AS bills, sum(total)::text AS total FROM ${name()}.pos_bill WHERE branch_id = '${BRANCH}'`;
    const here = (await h.admin.query(money)).rows[0];
    say(`internet off for ${ORDERS} orders and 3 shift closings: caught up in ${(wait / 1000).toFixed(1)} s; bills ${here.bills}, total ${here.total}`);
    expect(different).toEqual([]);
    expect((await onReplica(money))[0]).toEqual(here);
  }, 600_000);

  it('known limits, so that later stages handle them: sequences are not copied; a row written on both sides stops the copy', async () => {
    const seq = `SELECT last_value::text AS v FROM ${name()}.outbox_entity_seq`;
    expect((await onReplica<{ v: string }>(seq))[0]!.v).not.toBe((await h.admin.query<{ v: string }>(seq)).rows[0]!.v);
    const row = `INSERT INTO ${name()}.uom_master (id, name, unit_type) VALUES ('c0000000-0000-4000-8000-0000000000aa', 'Both sides', 'COUNT')`;
    await onReplica(row);
    await h.admin.query(row);
    await f.drainOutbox();
    await sleep(3000);
    await expect(caughtUp(3000)).rejects.toThrow('did not catch up');
    // Repair: take the replica's own row away (the no-delete guards hold there too, so as a replication session); the copy goes on by itself.
    await onReplica(`SET session_replication_role = replica; DELETE FROM ${name()}.uom_master WHERE id = 'c0000000-0000-4000-8000-0000000000aa'; RESET session_replication_role`);
    await caughtUp();
    expect((await differences()).different).toEqual([]);
  }, 180_000);
});
