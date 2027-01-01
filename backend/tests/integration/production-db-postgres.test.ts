import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 5.4, migration 202612310140 (docs/engineering/mahir-5.4-production-contract.md 3, 7) on a
 * disposable per-run schema: upgrade from 202612310110 with PRD-0 batches present (kept, readable, reversible),
 * Down clean without 5.4 data and refused with it, re-run a no-op, the shipped grants (stamped columns, no DELETE),
 * the database repeating the rules (draft only, below zero for inputs only, the output-cost guard).
 */
const MIGRATION = '202612310140_inventory_production';
const h = createHarness('prd54db');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
const url = () => process.env.TEST_DATABASE_URL!;
const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
/** Later slices (e.g. 4.2's 202612310300) are rolled back first so that 5.4 is the newest. */
const downTo54 = () => runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
const user = (name: string) => h.users[name]!.id;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
}, 180_000);
afterAll(() => h.tearDown());

/** One transaction as the runtime role; the error message, or null when it committed. */
async function asRuntime(work: (c: PoolClient) => Promise<unknown>): Promise<string | null> {
  const client = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    await work(client);
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK');
    return String((error as Error).message);
  } finally {
    client.release();
  }
}
const movement = (c: PoolClient, id: string, item: string, type: string, delta: string, location = f.upper.id) => c.query(
  'INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, $4, $5)', [id, item, location, type, delta]);
const prd0 = async (c: PoolClient, item: string, quantity: string) => {
  const m = randomUUID();
  await movement(c, m, item, 'PRODUCTION_OUTPUT', quantity);
  await c.query(`INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, quantity, stock_movement_id, request_key, request_hash, recorded_by)
    VALUES ($1, 'branch-main', 'BATCH', $2, $3, $4, $5, $6, $7, $8)`, [randomUUID(), f.upper.id, item, quantity, m, `k-${randomUUID()}`, 'a'.repeat(64), user('Upper')]);
};

describe(`migration ${MIGRATION}`, () => {
  it('upgrade with PRD-0 batches present: Down without 5.4 data restores PRD-0, Up again keeps the rows (mode null, FINALIZED); re-run no-op', async () => {
    await downTo54();
    expect(await latest()).toBe(MIGRATION);
    expect(await asRuntime(c => prd0(c, f.dough.id, '7'))).toBeNull();
    const before = await h.count('SELECT count(*) AS n FROM production_batch');
    await runAuthoritativeMigrateDown(url(), h.schema);
    expect(await latest()).toBe('202612310110_menu_food_timing');
    expect((await h.admin.query(`SELECT to_regclass('production_batch_line') AS l, to_regclass('production_batch_output') AS o`)).rows[0]).toEqual({ l: null, o: null });
    expect((await h.admin.query(`SELECT is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'production_batch'
      AND column_name = 'stock_movement_id'`, [h.schema])).rows[0].is_nullable).toBe('NO');
    // Up again over the PRD-0 rows, the shipped grants applied again (both no-ops when repeated).
    await runAuthoritativeMigrate(url(), h.schema);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await h.count('SELECT count(*) AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).toBe(1);
    expect(await h.count(`SELECT count(*) AS n FROM production_batch WHERE mode IS NULL AND status = 'FINALIZED' AND revision = 0`)).toBe(before);
    const old = (await h.ok('Upper', 'GET', `/api/inventory/productions?item_id=${f.dough.id}`)).json() as { id: string; mode: null; status: string }[];
    expect(old.map(r => [r.mode, r.status])).toEqual([[null, 'FINALIZED']]);
    expect((await h.call('Upper', 'POST', `/api/inventory/productions/${old[0]!.id}/reverse`, { reason: 'Old batch was wrong' }, key())).statusCode).toBe(201);
  }, 120_000);

  it('Down refuses (and changes nothing) while a 5.4 production exists', async () => {
    const draft = await h.call('Owner', 'POST', '/api/inventory/productions', { location_id: f.upper.id, mode: 'MANUAL',
      outputs: [{ item_id: f.sauce.id, quantity: '1' }], lines: [{ item_id: f.cheese.id, quantity: '1' }] }, key());
    expect(draft.statusCode).toBe(201);
    await downTo54();
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({ stderr: expect.stringContaining('Rollback of slice 5.4 refused') });
    expect(await latest()).toBe(MIGRATION);
    // Back to the full set (and its grants) for the tests below.
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
  }, 120_000);
});

describe('the database repeats the rules (contract 3.1, 3.2)', () => {
  // PKQ-313: the fixture's typed purchase gives no rate; after the Downs above, which refuse a default price, cheese costs Rs 1 450 / kg.
  beforeAll(() => h.ok('Owner', 'PATCH', `/api/inventory/items/${f.cheese.id}`, { default_price: '1450' }, 200));

  it('grants: stamped columns refused, no DELETE; only a draft changes; outputs / lines insert-only after finalize', async () => {
    const made = (await h.ok('Owner', 'POST', '/api/inventory/productions', { location_id: f.upper.id, mode: 'MANUAL',
      outputs: [{ item_id: f.sauce.id, quantity: '2', share_pct: '60' }, { item_id: f.dough.id, quantity: '2', share_pct: '40' }],
      lines: [{ item_id: f.cheese.id, quantity: '1' }], finalize: true }, 201, key())).json();
    expect(made).toMatchObject({ total_cost: '1450.00', outputs: [{ cost: '870.00' }, { cost: '580.00' }] });
    const id = made.id as string;
    const refused: [string, unknown[], RegExp][] = [
      ['UPDATE production_batch SET total_cost = 1 WHERE id = $1', [id], /permission denied/],
      ['UPDATE production_batch SET output_cost = 1 WHERE id = $1', [id], /permission denied/],
      ['UPDATE production_batch SET note = $2 WHERE id = $1', [id, 'later'], /PRODUCTION_NOT_DRAFT/],
      ['UPDATE production_batch_output SET cost = 1 WHERE batch_id = $1', [id], /permission denied/],
      ['UPDATE production_batch_output SET share_pct = 50 WHERE batch_id = $1', [id], /permission denied/],
      ['UPDATE production_batch_output SET stock_movement_id = NULL WHERE batch_id = $1', [id], /PRODUCTION_NOT_DRAFT/],
      ['UPDATE production_batch_line SET rate = 1 WHERE batch_id = $1', [id], /PRODUCTION_NOT_DRAFT/],
      ['DELETE FROM production_batch_line WHERE batch_id = $1', [id], /permission denied/],
      ['DELETE FROM production_batch_output WHERE batch_id = $1', [id], /permission denied/],
      ['DELETE FROM production_batch WHERE id = $1', [id], /permission denied/],
    ];
    for (const [sql, params, pattern] of refused) expect(await asRuntime(c => c.query(sql, params)), sql).toMatch(pattern);
    // The schema owner too: rows of history are never deleted.
    await expect(h.admin.query('DELETE FROM production_batch_output WHERE batch_id = $1', [id])).rejects.toThrow();
    await expect(h.admin.query('DELETE FROM production_batch_line WHERE batch_id = $1', [id])).rejects.toThrow();
    await expect(h.admin.query('DELETE FROM production_batch WHERE id = $1', [id])).rejects.toThrow();
    // Insert-time stamps: a draft starts costless, the runtime cannot set a cost, a status or a scale.
    expect(await asRuntime(c => c.query(`INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, request_key, request_hash, recorded_by, mode, total_cost)
      VALUES ($1, 'branch-main', 'BATCH', $2, $3, 'k-x1', $4, $5, 'MANUAL', 5)`, [randomUUID(), f.upper.id, f.sauce.id, 'a'.repeat(64), user('Owner')]))).toMatch(/permission denied/);
    expect(await asRuntime(c => c.query(`INSERT INTO production_batch_output (id, branch_id, batch_id, revision, output_no, item_id, cost)
      VALUES ($1, 'branch-main', $2, 0, 3, $3, 1)`, [randomUUID(), id, f.oil.id]))).toMatch(/permission denied/);
  });

  it('below zero: a PRODUCTION_INPUT may take a balance below zero (PKQ-122); an output reversal may not; each movement is linked at COMMIT', async () => {
    expect(await asRuntime(c => movement(c, randomUUID(), f.oil.id, 'PRODUCTION_INPUT', '-5'))).toMatch(/not linked to a batch/);
    expect(await asRuntime(c => movement(c, randomUUID(), f.oil.id, 'PRODUCTION_INPUT', '5'))).toMatch(/stock_movement_check/);
    expect(await asRuntime(c => movement(c, randomUUID(), f.oil.id, 'PRODUCTION_INPUT_REVERSAL', '-5'))).toMatch(/below zero/);
    expect(await asRuntime(c => movement(c, randomUUID(), f.oil.id, 'PRODUCTION_REVERSAL', '-5'))).toMatch(/below zero/);
    const made = await h.call('Owner', 'POST', '/api/inventory/productions', { location_id: f.lower.id, mode: 'MANUAL',
      outputs: [{ item_id: f.sauce.id, quantity: '1' }], lines: [{ item_id: f.oil.id, quantity: '3' }], finalize: true }, key());
    expect(made.statusCode).toBe(201);
    expect(Number((await h.admin.query('SELECT sum(quantity_delta) AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [f.oil.id, f.lower.id])).rows[0].b))
      .toBe(-3);
  });

  it('guard: output 1\'s cost is never below zero (CHECK production_batch_output_cost)', async () => {
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await expect(client.query(`UPDATE production_batch SET output_cost = -0.01 WHERE mode IS NOT NULL AND output_cost IS NOT NULL`))
        .rejects.toMatchObject({ constraint: 'production_batch_output_cost' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('5.4 review: the finalize trigger refuses shares 70 + 29 below the API (PRODUCTION_SHARES_NOT_100)', () => {
  /** A MANUAL draft written in SQL as the runtime role: output 1 (sauce 2, header share 70), output 2 (dough 1, `share2`), line cheese 1. */
  async function sqlDraft(share2: string): Promise<string> {
    const id = randomUUID();
    expect(await asRuntime(async c => {
      await c.query(`INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, quantity, request_key, request_hash, recorded_by, mode, share_pct)
        VALUES ($1, 'branch-main', 'BATCH', $2, $3, 2, $4, $5, $6, 'MANUAL', 70)`, [id, f.upper.id, f.sauce.id, `k-${randomUUID()}`, 'a'.repeat(64), user('Owner')]);
      await c.query(`INSERT INTO production_batch_output (id, branch_id, batch_id, revision, output_no, item_id, quantity, share_pct)
        VALUES ($1, 'branch-main', $2, 0, 2, $3, 1, $4)`, [randomUUID(), id, f.dough.id, share2]);
      await c.query(`INSERT INTO production_batch_line (id, branch_id, batch_id, revision, line_no, item_id, quantity)
        VALUES ($1, 'branch-main', $2, 0, 1, $3, 1)`, [randomUUID(), id, f.cheese.id]);
    })).toBeNull();
    return id;
  }
  /** The finalize transaction as the repository writes it: movements, linked, then the status UPDATE of the trigger. */
  const finalizeInSql = (id: string) => asRuntime(async c => {
    const [out1, out2, input] = [randomUUID(), randomUUID(), randomUUID()];
    await movement(c, out1, f.sauce.id, 'PRODUCTION_OUTPUT', '2');
    await movement(c, out2, f.dough.id, 'PRODUCTION_OUTPUT', '1');
    await movement(c, input, f.cheese.id, 'PRODUCTION_INPUT', '-1');
    await c.query('UPDATE production_batch_line SET stock_movement_id = $2 WHERE batch_id = $1', [id, input]);
    await c.query('UPDATE production_batch_output SET stock_movement_id = $2 WHERE batch_id = $1', [id, out2]);
    await c.query(`UPDATE production_batch SET status = 'FINALIZED', stock_movement_id = $2, updated_by = $3, finalized_by = $3 WHERE id = $1`,
      [id, out1, user('Owner')]);
  });
  const state = async (id: string) => ({
    status: (await h.admin.query('SELECT status FROM production_batch WHERE id = $1', [id])).rows[0].status as string,
    movements: await h.count(`SELECT count(*) AS n FROM stock_movement WHERE item_id = ANY($1::uuid[]) AND location_id = $2`,
      [[f.sauce.id, f.dough.id, f.cheese.id], f.upper.id]),
  });

  it('70 + 29 -> refused, nothing changes (status, stock); the same draft with 30 finalizes', async () => {
    const short = await sqlDraft('29');
    const before = await state(short);
    expect(before.status).toBe('DRAFT');
    expect(await finalizeInSql(short)).toMatch(/^PRODUCTION_SHARES_NOT_100: the cost shares of the outputs total exactly 100 %/);
    expect(await state(short)).toEqual(before);
    const full = await sqlDraft('30');
    expect(await finalizeInSql(full)).toBeNull();
    expect(await state(full)).toEqual({ status: 'FINALIZED', movements: before.movements + 3 });
  });
});
