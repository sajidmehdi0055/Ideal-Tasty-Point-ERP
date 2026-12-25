import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key as posKey, pos3 } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeClosingRowsForDownTest } from './helpers/notification-rows.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { countErrorReasons } from './helpers/count-reasons.js';

/**
 * Mahir parity slice 5.5, wastage: the database side (docs/engineering/mahir-5.5-wastage-contract.md 3, 7) on real
 * PostgreSQL — migration fresh / re-run / upgrade from main's head with stock and recipes present, Down refused with
 * data and exact without, the order with 5.4's phrases, the runtime grants, every refusal of 3.4 as the schema owner,
 * and the POS-5 spare rows through POS's read contract pos_spare_wastage_read.
 */
const MIGRATION = '202612310070_inventory_wastage';
const MAIN_HEAD = '202612310060_deal_cancel_addons';
/** The newest migration file: later slices (e.g. Mahir 1.8) follow 5.5 and are rolled back first so a Down targets 5.5 itself. */
const NEWEST = readdirSync('migrations').filter(name => name.endsWith('.sql')).sort().at(-1)!.replace(/\.sql$/, '');
const h = createHarness('wst55db');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const connectionString = () => process.env.TEST_DATABASE_URL!;

/** Runs SQL as the schema owner in a transaction that is always rolled back (deferred checks forced); the error, if any. */
async function refused(statements: (client: PoolClient) => Promise<unknown>): Promise<Error | null> {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await statements(client);
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    return null;
  } catch (error) {
    return error as Error;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}
const user = (name: string) => h.users[name]!.id;
const sessionOf = async (name: string) => (await h.admin.query(
  'SELECT id FROM user_session WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [user(name)])).rows[0].id as string;

interface EntryFields {
  kind?: string; location?: string; item?: string | null; pack?: string | null; size?: string | null; orderType?: string | null; quantity?: string;
  reason?: string; note?: string | null; by?: string; session?: string | null; extra?: Record<string, unknown>;
}
async function insertEntry(client: PoolClient, e: EntryFields = {}): Promise<Json> {
  const kind = e.kind ?? 'RAW';
  const columns: Record<string, unknown> = {
    id: randomUUID(), branch_id: 'branch-main', kind, location_id: e.location ?? f.store.id,
    item_id: e.item === undefined ? (kind === 'FOOD' ? null : f.cheese.id) : e.item, pack_variant_id: e.pack ?? null,
    menu_item_size_id: e.size === undefined ? (kind === 'FOOD' ? f.menu.pizza.large : null) : e.size,
    order_type: e.orderType === undefined ? (kind === 'FOOD' ? 'DINE_IN' : null) : e.orderType, quantity: e.quantity ?? '1', reason: e.reason ?? 'SPOILED',
    note: e.note ?? null, recorded_by: user(e.by ?? 'Manager'), session_id: e.session ?? null, ...e.extra,
  };
  const names = Object.keys(columns);
  return (await client.query(`INSERT INTO wastage_entry (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
    Object.values(columns))).rows[0];
}
async function movement(client: PoolClient, itemId: string, locationId: string, delta: string, type = 'WASTAGE'): Promise<string> {
  const id = randomUUID();
  await client.query('INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason) VALUES ($1, $2, $3, $4, $5, NULL)',
    [id, itemId, locationId, type, delta]);
  await client.query(
    `INSERT INTO stock_movement_audit (id, stock_movement_id, branch_id, actor_id, actor_role, action, before_data, after_data)
     VALUES ($1, $2, 'branch-main', $3, 'MANAGER', 'CREATE', NULL, '{}'::jsonb)`, [randomUUID(), id, user('Manager')]);
  return id;
}
async function line(client: PoolClient, entryId: string, no: number, itemId: string, quantity: string, extra: { movement?: string | null; cover?: string | null; rate?: string } = {}) {
  await client.query(
    `INSERT INTO wastage_line (id, branch_id, wastage_id, line_no, item_id, quantity_base, rate, rate_source, stock_movement_id, covered_by_count_line_id)
     VALUES ($1, 'branch-main', $2, $3, $4, $5, $6, $7, $8, $9)`,
    [randomUUID(), entryId, no, itemId, quantity, extra.rate ?? null, extra.rate ? 'PURCHASE' : null, extra.movement ?? null, extra.cover ?? null]);
}
const approve = (client: PoolClient, entryId: string, by = 'Manager', versionId: string | null = null) => client.query(
  `UPDATE wastage_entry SET status = 'APPROVED', decided_by = $2, recipe_version_id = $3 WHERE id = $1`, [entryId, user(by), versionId]);

let rice: { id: string };
let box: { id: string };
let versionId: string;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  const raw = async (name: string, base = f.kg) => (await h.ok('Owner', 'POST', '/api/inventory/items',
    { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: base.name, brand: 'House' })).json() as { id: string };
  rice = await raw('Rice');
  box = await raw('Box', f.pcs);
  for (const [item, location, qty] of [[f.cheese.id, f.store.id, '10'], [rice.id, f.store.id, '10'], [rice.id, f.biryaniLoc.id, '10'],
    [box.id, f.biryaniLoc.id, '10'], [f.cheese.id, f.biryaniLoc.id, '10']] as const) {
    await h.ok('Owner', 'POST', '/api/inventory/stock/opening', { item_id: item, location_id: location, quantity: qty });
  }
  const recipe = await h.call('Owner', 'PUT', `/api/inventory/recipes/${f.menu.pizza.large}`, {
    base_version_id: null, lines: [{ item_id: f.cheese.id, pack_variant_id: null, quantity: '0.18' }, { item_id: rice.id, pack_variant_id: null, quantity: '0.25' },
      { item_id: box.id, pack_variant_id: null, quantity: '1', order_types: ['DELIVERY', 'TAKEAWAY'] }],
  }, key());
  if (recipe.statusCode !== 200) throw new Error(`recipe: ${recipe.statusCode} ${recipe.body}`);
  versionId = recipe.json().version.id as string;
  await h.addUser('Biryani', 'KITCHEN', { kitchen: f.biryaniLoc.id });
}, 180_000);
afterAll(() => h.tearDown());

describe('migration (contract 3, 3.4)', () => {
  it('later slices rolled back first; Down without wastage data removes only 5.5 and keeps stock, menu and recipes; upgrade from main\'s head; re-run is a no-op', async () => {
    const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name;
    expect(await latest()).toBe(NEWEST);
    await runAuthoritativeMigrateDownTo(connectionString(), h.schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
    const data = async () => ({
      movements: await h.count('SELECT count(*) AS n FROM stock_movement'),
      lines: await h.count('SELECT count(*) AS n FROM menu_recipe_line'),
      seeds: (await h.admin.query(`SELECT role, permission_code FROM role_permission WHERE permission_code LIKE 'wastage.%' ORDER BY 1, 2`)).rows,
    });
    const before = await data();
    expect(before.seeds).toEqual([
      { role: 'KITCHEN', permission_code: 'wastage.record' }, { role: 'KITCHEN', permission_code: 'wastage.view' },
      { role: 'MANAGER', permission_code: 'wastage.approve' }, { role: 'MANAGER', permission_code: 'wastage.record' },
      { role: 'MANAGER', permission_code: 'wastage.view' }, { role: 'STORE_KEEPER', permission_code: 'wastage.record' },
      { role: 'STORE_KEEPER', permission_code: 'wastage.view' },
    ]);
    await runAuthoritativeMigrateDown(connectionString(), h.schema);
    expect(await latest()).toBe(MAIN_HEAD);
    expect(await h.count(`SELECT count(*) AS n FROM pg_class WHERE relnamespace = $1::text::regnamespace AND relname LIKE '%wastage%'`, [h.schema])).toBe(0);
    expect(await h.count(`SELECT count(*) AS n FROM pg_proc WHERE pronamespace = $1::text::regnamespace AND proname LIKE '%wastage%'`, [h.schema])).toBe(0);
    expect((await h.admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass`)).rows[0].d).not.toContain('WASTAGE');
    expect(await data()).toEqual({ ...before, seeds: [] });
    await runAuthoritativeMigrate(connectionString(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await latest()).toBe(NEWEST);
    expect(await h.count('SELECT count(*) AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).toBe(1);
    expect(await data()).toEqual(before);
    const names = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY name')).rows.map((r: Json) => r.name);
    const applied = await names();
    await runAuthoritativeMigrate(connectionString(), h.schema);
    expect(await names()).toEqual(applied);
  }, 120_000);

  it('fresh schema: main\'s head -> Up -> Down leaves the schema exactly as before; on top of 5.4\'s two phrases both ways', async () => {
    const schema = `wst55fresh_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString: connectionString(), options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE connamespace = $1::text::regnamespace
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname || ' ' || md5(pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'R ' || relname || ' ' || relkind::text FROM pg_class WHERE relnamespace = $1::text::regnamespace
      UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      UNION ALL SELECT 'P ' || role || ' ' || permission_code FROM role_permission
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const mainDir = mkdtempSync(join(tmpdir(), 'wst55-main-'));
    for (const file of readdirSync('migrations').filter(name => name <= `${MAIN_HEAD}.sql`)) copyFileSync(join('migrations', file), join(mainDir, file));
    const phrases = async () => ({
      check: (await admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'stock_movement_check' AND connamespace = $1::text::regnamespace`, [schema])).rows[0].d as string,
      fn: (await admin.query(`SELECT pg_get_functiondef('inventory_validate_stock_movement'::regproc) AS d`)).rows[0].d as string,
    });
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString(), schema, undefined, mainDir);
      const before = await shape();
      // Up to 5.5 only (later slices follow it), so each single Down below is 5.5's own.
      await runAuthoritativeMigrate(connectionString(), schema, MIGRATION);
      const up = await phrases();
      expect(up.check).toContain(`'SALE'::text, 'WASTAGE'::text]`);
      expect(up.fn).toContain(`NOT IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'SALE', 'WASTAGE')`);
      await runAuthoritativeMigrateDown(connectionString(), schema);
      expect(await shape()).toEqual(before);
      // 5.4's two phrase changes first (simulated as its contract 3.1 words them), then 5.5 Up and Down.
      await admin.query(`DO $$ DECLARE d text; src text; BEGIN
        d := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_movement_type_check' AND conrelid = 'stock_movement'::regclass));
        EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_movement_type_check, ADD CONSTRAINT stock_movement_movement_type_check '
          || replace(d, '''SALE_REVERSAL''::text]', '''SALE_REVERSAL''::text, ''PRODUCTION_INPUT''::text]');
        d := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass));
        EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check, ADD CONSTRAINT stock_movement_check '
          || replace(d, '''SALE''::text]', '''SALE''::text, ''PRODUCTION_INPUT''::text]');
        src := pg_get_functiondef('inventory_validate_stock_movement'::regproc);
        EXECUTE replace(src, '''SALE'')', '''SALE'', ''PRODUCTION_INPUT'')');
      END $$`);
      const with54 = await phrases();
      await runAuthoritativeMigrate(connectionString(), schema, MIGRATION);
      const both = await phrases();
      expect(both.check).toContain(`'SALE'::text, 'WASTAGE'::text, 'PRODUCTION_INPUT'::text]`);
      expect(both.fn).toContain(`NOT IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'SALE', 'WASTAGE', 'PRODUCTION_INPUT')`);
      await runAuthoritativeMigrateDown(connectionString(), schema);
      expect(await phrases()).toEqual(with54);
    } finally {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 180_000);
});

describe('grants (contract 3.2)', () => {
  it('stamped columns are not insertable, decisions only through the granted columns; no DELETE / TRUNCATE', async () => {
    const may = async (table: string, column: string, privilege: string) => (await h.admin.query(
      'SELECT has_column_privilege($1, $2, $3, $4) AS ok', [h.role, `${h.schema}.${table}`, column, privilege])).rows[0].ok as boolean;
    for (const column of ['wastage_number', 'conversion_factor', 'quantity_base', 'base_uom_id', 'recorded_role', 'created_at', 'business_date',
      'decided_role', 'decided_at', 'total_cost', 'unpriced_lines', 'status']) {
      expect(await may('wastage_entry', column, 'INSERT'), column).toBe(false);
    }
    for (const column of ['total_cost', 'unpriced_lines', 'decided_role', 'quantity', 'note', 'reason']) expect(await may('wastage_entry', column, 'UPDATE'), column).toBe(false);
    for (const column of ['status', 'decided_by', 'decision_note', 'live_version']) expect(await may('wastage_entry', column, 'UPDATE'), column).toBe(true);
    expect(await may('wastage_line', 'cost', 'INSERT')).toBe(false);
    expect(await may('wastage_line', 'base_uom_id', 'INSERT')).toBe(false);
    expect(await may('wastage_audit', 'actor_role', 'INSERT')).toBe(false);
    expect((await h.admin.query('SELECT has_table_privilege($1, $2, $3) AS ok', [h.role, `${h.schema}.wastage_audit`, 'SELECT'])).rows[0].ok).toBe(false);
    for (const table of ['wastage_entry', 'wastage_line', 'wastage_audit']) {
      for (const privilege of ['DELETE', 'TRUNCATE']) {
        expect((await h.admin.query('SELECT has_table_privilege($1, $2, $3) AS ok', [h.role, `${h.schema}.${table}`, privilege])).rows[0].ok, `${table} ${privilege}`).toBe(false);
      }
    }
    expect((await h.admin.query('SELECT has_table_privilege($1, $2, $3) AS ok', [h.role, `${h.schema}.pos_spare_wastage_read`, 'SELECT'])).rows[0].ok).toBe(true);
    // As the runtime role itself: a stamped column on insert and an UPDATE of total_cost are refused.
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await expect(client.query(`INSERT INTO wastage_entry (id, branch_id, kind, location_id, item_id, quantity, reason, recorded_by, total_cost)
        VALUES ($1, 'branch-main', 'RAW', $2, $3, 1, 'SPOILED', $4, 5)`, [randomUUID(), f.store.id, f.cheese.id, user('Manager')])).rejects.toThrow(/permission denied/);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await expect(client.query('UPDATE wastage_entry SET total_cost = 1')).rejects.toThrow(/permission denied/);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await expect(client.query('DELETE FROM wastage_entry')).rejects.toThrow(/permission denied/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('database rules (contract 3.1, 3.4) as the schema owner', () => {
  it('insert: stamps, Kitchen kitchen set, kinds, note, plates, food at a kitchen, session of another user, number system generated', async () => {
    const ok = await refused(async c => {
      const row = await insertEntry(c, { by: 'Upper', location: f.freezer.id, item: f.sauce.id, kind: 'WIP', quantity: '2', session: await sessionOf('Upper') });
      expect(row).toMatchObject({ wastage_number: expect.stringMatching(/^WST-\d{6,}$/), recorded_role: 'KITCHEN', status: 'PENDING', conversion_factor: '1.000000',
        quantity_base: '2.000000', total_cost: null, live_version: '0' });
      const packed = await insertEntry(c, { pack: f.cheeseBlock, quantity: '1.5' });
      expect(packed).toMatchObject({ conversion_factor: '2.000000', quantity_base: '3.000000' });
      const food = await insertEntry(c, { kind: 'FOOD', location: f.biryaniLoc.id, by: 'Biryani', quantity: '3' });
      expect(food).toMatchObject({ item_id: null, quantity_base: null, base_uom_id: null, order_type: 'DINE_IN' });
    });
    expect(ok).toBeNull();
    const cases: [EntryFields, RegExp][] = [
      [{ by: 'Upper', location: f.store.id }, /WASTAGE_NOT_YOUR_KITCHEN/],
      [{ by: 'Upper', location: f.lower.id }, /WASTAGE_NOT_YOUR_KITCHEN/],
      [{ kind: 'WIP', item: f.cheese.id }, /WASTAGE_ITEM_KIND/],
      [{ kind: 'RAW', item: f.sauce.id }, /WASTAGE_ITEM_KIND/],
      [{ reason: 'OTHER' }, /wastage_entry_shape/],
      [{ kind: 'FOOD', location: f.upper.id, quantity: '1.5' }, /wastage_entry_shape/],
      [{ kind: 'FOOD', location: f.upper.id, quantity: '1001' }, /wastage_entry_shape/],
      [{ kind: 'FOOD', location: f.store.id }, /WASTAGE_LOCATION_INVALID/],
      [{ kind: 'FOOD', location: f.upper.id, size: f.menu.pizza.medium }, /WASTAGE_NO_RECIPE/],
      [{ kind: 'FOOD', location: f.upper.id, size: f.menu.deal.size }, /menu item size \(not a deal\)/],
      [{ kind: 'FOOD', location: f.upper.id, orderType: null }, /wastage_entry_shape/],
      [{ item: f.retired.id }, /ITEM_INACTIVE/],
      [{ pack: f.doughTray }, /BATCH_PACK_INVALID/],
      [{ note: ' padded' }, /check constraint/],
      [{ note: `bad ${String.fromCodePoint(0x202e)} note` }, /wastage_entry_plain_text/],
      [{ extra: { wastage_number: 'WST-999999' } }, /system generated/],
      [{ extra: { status: 'APPROVED' } }, /starts as PENDING/],
    ];
    for (const [fields, error] of cases) {
      expect(String(await refused(c => insertEntry(c, fields))), JSON.stringify(fields)).toMatch(error);
    }
    expect(String(await refused(async c => insertEntry(c, { session: await sessionOf('Upper') })))).toMatch(/ACTOR_INVALID/);
  });

  it('decide: only Owner / Manager, once; exact lines (FOOD by the version in force for the order type); costs stamped', async () => {
    // RAW approved: cost stamped, total = sum.
    expect(await refused(async c => {
      const e = await insertEntry(c, { quantity: '2' });
      await line(c, e.id, 1, f.cheese.id, '2', { movement: await movement(c, f.cheese.id, f.store.id, '-2'), rate: '100.1234565' });
      await approve(c, e.id);
      const row = (await c.query('SELECT status, decided_role, total_cost::text AS t, unpriced_lines FROM wastage_entry WHERE id = $1', [e.id])).rows[0];
      expect(row).toEqual({ status: 'APPROVED', decided_role: 'MANAGER', t: '200.25', unpriced_lines: 0 });
      // live_version may grow alone on a decided entry, never shrink.
      await c.query('UPDATE wastage_entry SET live_version = 5 WHERE id = $1', [e.id]);
      await c.query('SAVEPOINT shrink');
      await expect(c.query('UPDATE wastage_entry SET live_version = 4 WHERE id = $1', [e.id])).rejects.toThrow(/only grows/);
      await c.query('ROLLBACK TO SAVEPOINT shrink');
    })).toBeNull();
    // FOOD Takeaway, 2 plates: cheese 0.36, rice 0.5, box 2; one unpriced -> total NULL.
    expect(await refused(async c => {
      const e = await insertEntry(c, { kind: 'FOOD', location: f.biryaniLoc.id, orderType: 'TAKEAWAY', quantity: '2' });
      await line(c, e.id, 1, f.cheese.id, '0.36', { movement: await movement(c, f.cheese.id, f.biryaniLoc.id, '-0.36'), rate: '100' });
      await line(c, e.id, 2, rice.id, '0.5', { movement: await movement(c, rice.id, f.biryaniLoc.id, '-0.5') });
      await line(c, e.id, 3, box.id, '2', { movement: await movement(c, box.id, f.biryaniLoc.id, '-2'), rate: '0.5' });
      await approve(c, e.id, 'Owner', versionId);
      expect((await c.query('SELECT total_cost, unpriced_lines, decided_role FROM wastage_entry WHERE id = $1', [e.id])).rows[0])
        .toEqual({ total_cost: null, unpriced_lines: 1, decided_role: 'OWNER' });
    })).toBeNull();
    const cases: [string, (c: PoolClient) => Promise<unknown>, RegExp][] = [
      ['Kitchen decider', async c => approve(c, (await insertEntry(c)).id, 'Upper'), /WASTAGE_DECIDER_NOT_MANAGER/],
      ['second decision', async c => {
        const e = await insertEntry(c);
        await c.query(`UPDATE wastage_entry SET status = 'REJECTED', decided_by = $2, decision_note = 'Not lost' WHERE id = $1`, [e.id, user('Manager')]);
        await c.query(`UPDATE wastage_entry SET status = 'REJECTED', decided_by = $2, decision_note = 'Again' WHERE id = $1`, [e.id, user('Owner')]);
      }, /WASTAGE_NOT_PENDING/],
      ['reject without note', async c => c.query(`UPDATE wastage_entry SET status = 'REJECTED', decided_by = $2 WHERE id = $1`, [(await insertEntry(c)).id, user('Manager')]),
        /wastage_entry_shape/],
      ['takeaway without the box', async c => {
        const e = await insertEntry(c, { kind: 'FOOD', location: f.biryaniLoc.id, orderType: 'TAKEAWAY' });
        await line(c, e.id, 1, f.cheese.id, '0.18', { movement: await movement(c, f.cheese.id, f.biryaniLoc.id, '-0.18') });
        await line(c, e.id, 2, rice.id, '0.25', { movement: await movement(c, rice.id, f.biryaniLoc.id, '-0.25') });
        await approve(c, e.id, 'Manager', versionId);
      }, /WASTAGE_LINES_MISMATCH/],
      ['wrong raw quantity', async c => {
        const e = await insertEntry(c, { quantity: '2' });
        await line(c, e.id, 1, f.cheese.id, '1', { movement: await movement(c, f.cheese.id, f.store.id, '-1') });
        await approve(c, e.id);
      }, /WASTAGE_LINES_MISMATCH/],
      ['food without version', async c => {
        const e = await insertEntry(c, { kind: 'FOOD', location: f.biryaniLoc.id });
        await line(c, e.id, 1, f.cheese.id, '0.18', { movement: await movement(c, f.cheese.id, f.biryaniLoc.id, '-0.18') });
        await line(c, e.id, 2, rice.id, '0.25', { movement: await movement(c, rice.id, f.biryaniLoc.id, '-0.25') });
        await approve(c, e.id);
      }, /WASTAGE_RECIPE_NOT_IN_FORCE/],
      ['nothing to reduce', async c => approve(c, (await insertEntry(c)).id), /WASTAGE_LINES_MISMATCH/],
      ['edit of a pending entry', async c => c.query('UPDATE wastage_entry SET quantity = 3 WHERE id = $1', [(await insertEntry(c)).id]), /WASTAGE_FIXED/],
      ['delete entry', async c => c.query('DELETE FROM wastage_entry WHERE id = $1', [(await insertEntry(c)).id]), /./],
      ['delete line', async c => {
        const e = await insertEntry(c);
        await line(c, e.id, 1, f.cheese.id, '1', { movement: await movement(c, f.cheese.id, f.store.id, '-1') });
        await approve(c, e.id);
        await c.query('DELETE FROM wastage_line WHERE wastage_id = $1', [e.id]);
      }, /./],
      ['lines left on a pending entry', async c => {
        const e = await insertEntry(c);
        await line(c, e.id, 1, f.cheese.id, '1', { movement: await movement(c, f.cheese.id, f.store.id, '-1') });
      }, /not approved in the same transaction/],
      ['unlinked WASTAGE movement', async c => movement(c, f.cheese.id, f.store.id, '-1'), /not linked to a wastage line/],
      ['positive WASTAGE', async c => movement(c, f.cheese.id, f.store.id, '1'), /stock_movement_check/],
      ['line of another movement', async c => {
        const e = await insertEntry(c, { quantity: '2' });
        await line(c, e.id, 1, f.cheese.id, '2', { movement: await movement(c, f.cheese.id, f.store.id, '-1') });
      }, /its own WASTAGE movement/],
      ['audit by the wrong actor', async c => {
        const e = await insertEntry(c, { by: 'Keeper' });
        await c.query(`INSERT INTO wastage_audit (id, branch_id, wastage_id, action, actor_id, after_data) VALUES ($1, 'branch-main', $2, 'RECORD', $3, '{}')`,
          [randomUUID(), e.id, user('Manager')]);
      }, /names the user and state/],
    ];
    for (const [name, statements, error] of cases) expect(String(await refused(statements)), name).toMatch(error);
  });

  it('count cover: only a finalised count line counted after the entry is named; an open one refuses (WASTAGE_COUNT_OPEN)', async () => {
    const count = (await h.ok('Owner', 'POST', '/api/inventory/counts', { location_id: f.store.id, item_ids: [rice.id] })).json();
    const countLine = count.lines[0].id as string;
    // Counted before the entry: the line moves normally and may not name the count.
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: countLine, counted_quantity: '9' }] }, 200);
    expect(await refused(async c => {
      const e = await insertEntry(c, { item: rice.id });
      await line(c, e.id, 1, rice.id, '1', { movement: await movement(c, rice.id, f.store.id, '-1') });
      await approve(c, e.id);
    })).toBeNull();
    expect(String(await refused(async c => {
      const e = await insertEntry(c, { item: rice.id });
      await line(c, e.id, 1, rice.id, '1', { cover: countLine });
    }))).toMatch(/WASTAGE_COUNT_COVER/);
    // Counted after the entry in a count still open (re-counted inside the same transaction): no line at all.
    for (const extra of [{ cover: countLine }, null]) {
      expect(String(await refused(async c => {
        const e = await insertEntry(c, { item: rice.id });
        await c.query('UPDATE stock_count_line SET counted_quantity = 8 WHERE id = $1', [countLine]);
        await line(c, e.id, 1, rice.id, '1', extra ?? { movement: await movement(c, rice.id, f.store.id, '-1') });
      })), String(extra)).toMatch(/WASTAGE_COUNT_OPEN/);
    }
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'Test count' }, 200);
    // A pending entry written now (committed through the API), then a count of rice finalised after it.
    const pending = (await h.call('Keeper', 'POST', '/api/inventory/wastage',
      { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '1', reason: 'SPOILED' }, key())).json();
    expect(pending.status).toBe('PENDING');
    // A finalised count counted after the entry: the line must name it and move nothing; the count stays frozen.
    const done = (await h.ok('Owner', 'POST', '/api/inventory/counts', { location_id: f.store.id, item_ids: [rice.id] })).json();
    const doneLine = done.lines[0].id as string;
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${done.id}/entries`, { entries: [{ line_id: doneLine, counted_quantity: '9' }] }, 200);
    await h.ok('Owner', 'POST', `/api/inventory/counts/${done.id}/submit`, {}, 200);
    await h.ok('Owner', 'POST', `/api/inventory/counts/${done.id}/finalise`, { round: 1, ...(await countErrorReasons(h.admin, done.id)) }, 200);
    expect(String(await refused(async c => {
      await line(c, pending.id, 1, rice.id, '1', { movement: await movement(c, rice.id, f.store.id, '-1') });
    }))).toMatch(/WASTAGE_COUNT_COVER/);
    expect(await refused(async c => {
      await line(c, pending.id, 1, rice.id, '1', { cover: doneLine });
      await approve(c, pending.id, 'Manager');
    })).toBeNull();
    expect(String(await refused(c => c.query(`UPDATE stock_count SET status = 'CANCELLED', status_reason = 'x' WHERE id = $1`, [done.id]))))
      .toMatch(/final and cannot be changed/);
    expect(String(await refused(c => c.query('UPDATE stock_count_line SET counted_quantity = NULL WHERE id = $1', [doneLine]))))
      .toMatch(/only be changed while the count is COUNTING/);
  });

  it('Down is refused while wastage history or a per-user override of the codes exists', async () => {
    const entry = await h.call('Manager', 'POST', '/api/inventory/wastage', { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '1', reason: 'SPOILED' }, key());
    expect(entry.statusCode).toBe(201);
    // Mahir 4.7 (newer) refuses its Down while typed counts exist; its history goes first so 5.5's own Down is tested.
    await removeClosingRowsForDownTest(h.admin);
    await runAuthoritativeMigrateDownTo(connectionString(), h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(connectionString(), h.schema)).rejects.toThrow(/Rollback of slice 5\.5 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM pgmigrations WHERE name = $1`, [MIGRATION])).toBe(1);
    expect((await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name).toBe(MIGRATION);
    // Later slices back up for the tests that follow.
    await runAuthoritativeMigrate(connectionString(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
  }, 120_000);
});

describe('POS-5 spare rows through pos_spare_wastage_read (contract 1.7, D-11)', () => {
  const p = createHarness('wst55pos');
  const pf = pos3(p);
  let spareId: string;
  let kitchen: string;
  beforeAll(async () => {
    await p.setUp();
    await p.addUser('Manager', 'MANAGER');
    await p.addUser('Cashier', 'CASHIER');
    const { m } = await pf.setUpMenu();
    await p.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
    kitchen = (await p.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Pizza kitchen'), location_type: 'KITCHEN' })).json().id as string;
    await p.addUser('PizzaKitchen', 'KITCHEN', { kitchen });
    await p.ok('Owner', 'PATCH', `/api/pos/departments/${m.pizzaDept}`, { stock_location_id: kitchen }, 200);
    const order = await pf.send('Cashier', pf.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
    await p.ok('PizzaScreen', 'POST', `/api/kds/tickets/${order.tickets[0].id}/ready`, {}, 200);
    const cancelled = await p.call('Manager', 'POST', `/api/pos/orders/${order.id}/cancellations`,
      { scope: 'ORDER', reason: 'Customer left', expected_amount: '2400' }, { 'idempotency-key': posKey() });
    if (cancelled.statusCode !== 201) throw new Error(`cancel: ${cancelled.statusCode} ${cancelled.body}`);
    spareId = cancelled.json().cancellation.lines[0].spare_id as string;
    await p.ok('Manager', 'POST', `/api/pos/spares/${spareId}/waste`, { reason: 'Went cold' }, 200);
  }, 180_000);
  afterAll(() => p.tearDown());

  it('shown read-only in "Sab" (no Rs), not with a status / kind / reason filter, not in the cards; scoped by the department\'s location; in the CSV', async () => {
    const all = (await p.ok('Owner', 'GET', '/api/inventory/wastage')).json() as Json[];
    const spare = all.find(r => r.id === spareId)!;
    expect(spare).toMatchObject({
      source: 'SPARE', status: 'SPARE', wastage_number: null, kind: null, location: { id: kitchen }, quantity: '2', spare_reason: 'Went cold',
      size: { size_name: 'Medium' }, order_number: expect.any(Number), recorded_by: { role: 'MANAGER' }, can_decide: false, reason: null,
    });
    expect(spare.department_name).toMatch(/Pizza/);
    expect(spare).not.toHaveProperty('value');
    for (const filter of ['status=PENDING', 'status=APPROVED', 'kind=FOOD', 'reason=OTHER']) {
      expect(((await p.ok('Owner', 'GET', `/api/inventory/wastage?${filter}`)).json() as Json[]).some(r => r.id === spareId), filter).toBe(false);
    }
    expect((await p.ok('Owner', 'GET', '/api/inventory/wastage/summary')).json()).toMatchObject({ entries_today: 0, pending_count: 0, top_reason_week: null, value_today: '0.00' });
    expect(((await p.ok('PizzaKitchen', 'GET', '/api/inventory/wastage')).json() as Json[]).map(r => r.id)).toEqual([spareId]);
    const csv = (await p.ok('Owner', 'GET', '/api/inventory/wastage/export.csv')).body;
    expect(csv).toContain(',SPARE,');
    expect(csv).toContain('Went cold');
  });
});
