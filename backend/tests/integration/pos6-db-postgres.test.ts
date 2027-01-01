import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { key as recipeKey, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { insertOwnerOnOldSchema } from './helpers/old-schema-owner.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * POS-6 database rules (docs/engineering/pos-6-contract.md 2.2, 12.1 D-1 … D-3
 * and the section-17 additions): every statement as the runtime role with
 * the shipped grants unless marked "as owner"; Up / Down / Up; the Up
 * refusal with an open day; one case per trigger refusal and the allowed twin.
 */
const MIGRATION = '202612210010_inventory_stock_from_sales';
/** Lands on top of POS-6 (owner 2026-12-15); the Down tests first step back over it (its Down recreates PUR-1 / PUR-2 empty). */
const REMOVE_PURCHASER = '202612220010_remove_purchaser';
const h = createHarness('pos6db');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let largeVersion: string;
let cheeseVersion: string;

const ITEM = (size: string, quantity: number, total: string, extra: Json = {}) => ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total, ...extra });
async function order(lines: unknown[], total: string): Promise<Json> {
  const response = await h.call('Cashier', 'POST', '/api/pos/orders',
    { pos_counter_id: f.menu.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: total, lines }, { 'idempotency-key': `k-${randomUUID()}` });
  if (response.statusCode !== 201) throw new Error(`order: ${response.statusCode} ${response.body}`);
  return response.json();
}
const user = (k: string) => h.users[k]!.id;
const sessionOf = async (k: string) => (await h.admin.query(
  'SELECT id FROM user_session WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1', [user(k)])).rows[0].id as string;

async function inTx(pool: Pool, work: (c: PoolClient) => Promise<unknown>): Promise<string | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    try {
      await work(client);
      await client.query('COMMIT');
      return null;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      return error instanceof Error ? error.message : String(error);
    }
  } finally {
    client.release();
  }
}
const asRuntime = (work: (c: PoolClient) => Promise<unknown>) => inTx(h.runtime, work);
const asOwner = (work: (c: PoolClient) => Promise<unknown>) => inTx(h.admin, work);

/** POS's part: the line (and its ticket and order) Ready by `actor`. */
async function makeReady(c: PoolClient, o: Json, actor: string) {
  await c.query(`UPDATE pos_order_line SET status = 'READY', ready_seq = ready_seq + 1, ready_at = clock_timestamp(), ready_by = $2 WHERE order_id = $1 AND status = 'NEW'`,
    [o.id, actor]);
  await c.query(`UPDATE kds_ticket SET status = 'READY', ready_at = clock_timestamp(), ready_by = $2 WHERE order_id = $1 AND status = 'NEW'`, [o.id, actor]);
  await c.query(`UPDATE pos_order SET kitchen_status = 'READY', ready_at = clock_timestamp() WHERE id = $1`, [o.id]);
}

interface Write {
  line: string; actor: string; session: string | null; kind?: string; cause?: string; location?: string | null; size?: string; quantity?: number;
  count?: number; parts?: [number, string, string, number, string | null][]; moves?: [string, string][]; spare?: string | null; source?: string | null;
  audit?: boolean; linkFirst?: boolean;
}
/** Inserts a consumption, its parts, SALE movements, links and audits (a valid Large write by default). Returns the consumption id. */
async function write(c: PoolClient, w: Write): Promise<string> {
  const id = randomUUID();
  const moves = w.moves ?? [[f.dough.id, '1'], [f.cheese.id, '0.15']];
  await c.query(`INSERT INTO sale_consumption (id, branch_id, order_line_id, ready_seq, kind, cause, location_id, menu_item_size_id, quantity, movement_count,
                   spare_id, source_consumption_id, actor_id, session_id)
                 SELECT $1, 'branch-main', $2, l.ready_seq, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12 FROM pos_order_line l WHERE l.id = $2`,
  [id, w.line, w.kind ?? 'DEDUCTED', w.cause ?? 'READY', w.location === undefined ? f.pizzaLoc.id : w.location, w.size ?? f.menu.pizza.large, w.quantity ?? 1,
    w.count ?? moves.length, w.spare ?? null, w.source ?? null, w.actor, w.session]);
  for (const [no, kind, target, quantity, version] of w.parts ?? [[1, 'SIZE', w.size ?? f.menu.pizza.large, 1, largeVersion]]) {
    await c.query(`INSERT INTO sale_consumption_part (consumption_id, part_no, target_kind, target_id, quantity, recipe_version_id) VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, no, kind, target, quantity, version]);
  }
  for (const [item, quantity] of moves) {
    const movement = randomUUID();
    await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'SALE', $4)`,
      [movement, item, f.pizzaLoc.id, `-${quantity}`]);
    const audit = () => c.query(`INSERT INTO stock_movement_audit (id, stock_movement_id, branch_id, actor_id, actor_role, action, after_data)
                                 VALUES ($1, $2, 'branch-main', 'forged', 'OWNER', 'CREATE', '{}'::jsonb)`, [randomUUID(), movement]);
    if (w.linkFirst === false) await audit();
    await c.query(`INSERT INTO sale_movement (movement_id, branch_id, consumption_id, direction, item_id, location_id, quantity_base) VALUES ($1, 'branch-main', $2, 'SALE', $3, $4, $5)`,
      [movement, id, item, f.pizzaLoc.id, quantity]);
    if (w.audit !== false && w.linkFirst !== false) await audit();
  }
  return id;
}

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('PizzaScreen', 'STATION', { department: f.menu.pizzaDept });
  await h.addUser('JuiceScreen', 'STATION', { department: f.menu.juiceDept });
  await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.pizzaDept}`, { stock_location_id: f.pizzaLoc.id }, 200);
  const recipe = async (target: string, lines: unknown[]) => {
    const r = await h.call('Owner', 'PUT', `/api/inventory/recipes/${target}`, { base_version_id: null, lines }, recipeKey());
    if (r.statusCode >= 300) throw new Error(r.body);
  };
  await recipe(f.menu.pizza.large, [{ item_id: f.dough.id, pack_variant_id: null, quantity: '1' }, { item_id: f.cheese.id, pack_variant_id: null, quantity: '0.15' }]);
  await recipe(f.menu.cheese, [{ item_id: f.cheese.id, pack_variant_id: null, quantity: '0.05' }]);
  const v = async (target: string) => (await h.admin.query(
    `SELECT v.id FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE' WHERE r.target_id = $1`, [target])).rows[0].id as string;
  largeVersion = await v(f.menu.pizza.large);
  cheeseVersion = await v(f.menu.cheese);
  await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201);
}, 180_000);
afterAll(() => h.tearDown());

describe('D-3: the allowed write and each trigger refusal (2.2, 17.4, 17.9, 17.10)', () => {
  const large = () => order([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
  const ok = async (o: Json, extra: Partial<Write> = {}) => asRuntime(async c => {
    await makeReady(c, o, user('PizzaScreen'));
    await write(c, { line: o.lines[0].id, actor: user('PizzaScreen'), session: await sessionOf('PizzaScreen'), ...extra });
  });

  it('allowed: a STATION\'s Ready write commits; the role and the audits are stamped from the row', async () => {
    const o = await large();
    expect(await ok(o)).toBeNull();
    const row = (await h.admin.query('SELECT actor_role, created_tx IS NOT NULL AS tx FROM sale_consumption WHERE order_line_id = $1', [o.lines[0].id])).rows[0];
    expect(row).toEqual({ actor_role: 'STATION', tx: true });
    const audits = (await h.admin.query(`SELECT DISTINCT a.actor_id, a.actor_role FROM stock_movement_audit a JOIN sale_movement sm ON sm.movement_id = a.stock_movement_id
      JOIN sale_consumption c ON c.id = sm.consumption_id WHERE c.order_line_id = $1`, [o.lines[0].id])).rows;
    expect(audits).toEqual([{ actor_id: user('PizzaScreen'), actor_role: 'STATION' }]);
  });

  it('D-2: the runtime may not name a stamped column', async () => {
    const o = await large();
    for (const column of ['actor_role', 'created_at', 'reversed_role']) {
      expect(await asRuntime(async c => {
        await makeReady(c, o, user('PizzaScreen'));
        await c.query(`INSERT INTO sale_consumption (id, branch_id, order_line_id, ready_seq, kind, cause, location_id, menu_item_size_id, quantity, actor_id, ${column})
                       VALUES ($1, 'branch-main', $2, 1, 'NO_RECIPE', 'READY', $3, $4, 1, $5, $6)`,
        [randomUUID(), o.lines[0].id, f.pizzaLoc.id, f.menu.pizza.large, user('PizzaScreen'), column === 'created_at' ? new Date() : 'OWNER']);
      })).toMatch(/permission denied/);
    }
    expect(await asRuntime(c => c.query('DELETE FROM sale_consumption'))).toMatch(/permission denied/);
  });

  it('the sale actor: a Cashier with cause READY; a revoked session (17.9); a user who did not make the line Ready (17.4 d); another department\'s screen (17.4 e)', async () => {
    let o = await large();
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('Cashier'));
      await write(c, { line: o.lines[0].id, actor: user('Cashier'), session: null });
    })).toMatch(/^SALE_ACTOR_INVALID/);
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('Cashier'));
      await write(c, { line: o.lines[0].id, actor: user('Cashier'), session: null, cause: 'HANDOVER' });
    })).toBeNull();
    o = await large();
    await h.addUser('RevokedScreen', 'STATION', { department: f.menu.pizzaDept });
    const revoked = await sessionOf('RevokedScreen');
    await h.admin.query(`UPDATE user_session SET revoked_at = now(), revoked_reason = 'LOGOUT' WHERE id = $1`, [revoked]);
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('RevokedScreen'));
      await write(c, { line: o.lines[0].id, actor: user('RevokedScreen'), session: revoked });
    })).toMatch(/^SALE_ACTOR_INVALID: session/);
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('Owner'));
      await write(c, { line: o.lines[0].id, actor: user('PizzaScreen'), session: null });
    })).toMatch(/^SALE_ACTOR_INVALID: user .* did not make line/);
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('JuiceScreen'));
      await write(c, { line: o.lines[0].id, actor: user('JuiceScreen'), session: null });
    // POS-2's line trigger refuses that Ready first; 17.4 (e) stays the Inventory backstop behind it.
    })).toMatch(/^SALE_ACTOR_INVALID: the screen of another department|A department screen marks Ready only in its own department/);
  });

  it('the line: a deal line; not Ready; quantity not the quantity left (17.4 b); a location other than the department link (17.4 a)', async () => {
    const deal = await order([{ kind: 'DEAL', item_id: f.menu.deal.id, quantity: 1, expected_line_total: '2000.00',
      parts: [{ part_id: f.menu.deal.pizzaPart, size_id: f.menu.pizza.medium, quantity: 1 }, { part_id: f.menu.deal.drinkPart, size_id: f.menu.pepsi.size, quantity: 1 },
        { part_id: f.menu.deal.drinkPart, size_id: f.menu.sevenUp.size, quantity: 1 }] }], '2000.00');
    const dealLine = deal.lines.find((l: Json) => l.kind === 'DEAL');
    expect(await asRuntime(async c => {
      await c.query(`INSERT INTO sale_consumption (id, branch_id, order_line_id, ready_seq, kind, cause, location_id, menu_item_size_id, quantity, actor_id)
        VALUES ($1, 'branch-main', $2, 1, 'NO_LOCATION', 'READY', NULL, $3, 1, $4)`, [randomUUID(), dealLine.id, dealLine.size_id ?? f.menu.deal.size, user('Owner')]);
    })).toMatch(/^SALE_LINE_INVALID/);
    const o = await large();
    expect(await asRuntime(c => write(c, { line: o.lines[0].id, actor: user('PizzaScreen'), session: null }))).toMatch(/^SALE_LINE_NOT_READY/);
    expect(await ok(o, { quantity: 2 })).toMatch(/^SALE_LINE_INVALID: quantity/);
    expect(await ok(o, { location: f.upper.id })).toMatch(/^SALE_LOCATION_INVALID/);
    expect(await ok(o, { kind: 'NO_LOCATION', location: null, count: 0, parts: [], moves: [] })).toMatch(/^SALE_LOCATION_INVALID/);
  });

  it('parts: version not in force; an add-on not on the line; parts of a NO_LOCATION consumption', async () => {
    const o = await large();
    expect(await ok(o, { parts: [[1, 'SIZE', f.menu.pizza.large, 1, cheeseVersion]] })).toMatch(/^SALE_PART_INVALID: .* not the version in force/);
    expect(await ok(o, { parts: [[1, 'SIZE', f.menu.pizza.large, 1, largeVersion], [2, 'ADDON', f.menu.cheese, 1, cheeseVersion]] }))
      .toMatch(/^SALE_PART_INVALID: add-on/);
    const juice = await order([ITEM(f.menu.mango.size, 1, '300.00')], '300.00');
    expect(await asRuntime(async c => {
      await makeReady(c, juice, user('JuiceScreen'));
      await write(c, { line: juice.lines[0].id, actor: user('JuiceScreen'), session: null, kind: 'NO_LOCATION', location: null, size: f.menu.mango.size, count: 0,
        moves: [], parts: [[1, 'SIZE', f.menu.mango.size, 1, null]] });
    })).toMatch(/^SALE_PART_INVALID: parts only/);
  });

  it('at COMMIT: movement_count; the line\'s add-ons all named (17.4 c); a SALE with no audit (17.10); an audit before the link', async () => {
    const o = await large();
    expect(await ok(o, { count: 3 })).toMatch(/^SALE_CONSUMPTION_INCOMPLETE/);
    const withAddon = await order([ITEM(f.menu.pizza.large, 1, '1750.00', { addon_ids: [f.menu.cheese] })], '1750.00');
    expect(await ok(withAddon)).toMatch(/^SALE_CONSUMPTION_INCOMPLETE: .* add-ons/);
    expect(await ok(withAddon, { parts: [[1, 'SIZE', f.menu.pizza.large, 1, largeVersion], [2, 'ADDON', f.menu.cheese, 1, cheeseVersion]],
      moves: [[f.dough.id, '1'], [f.cheese.id, '0.2']] })).toBeNull();
    expect(await ok(o, { audit: false })).toMatch(/has no audit row/);
    expect(await ok(o, { linkFirst: false })).toMatch(/^SALE_MOVEMENT_INVALID: the audit of a sale movement comes after its link/);
    expect(await asRuntime(async c => {
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'SALE', -1)`, [randomUUID(), f.oil.id, f.pizzaLoc.id]);
    })).toMatch(/is not linked to a consumption/);
  });

  it('the link: a SALE of another quantity than its movement; a SALE for a NO_RECIPE consumption', async () => {
    const o = await large();
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('PizzaScreen'));
      const id = await write(c, { line: o.lines[0].id, actor: user('PizzaScreen'), session: null, moves: [] , count: 0 });
      const movement = randomUUID();
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'SALE', -1)`, [movement, f.oil.id, f.pizzaLoc.id]);
      await c.query(`INSERT INTO sale_movement (movement_id, branch_id, consumption_id, direction, item_id, location_id, quantity_base) VALUES ($1, 'branch-main', $2, 'SALE', $3, $4, 2)`,
        [movement, id, f.oil.id, f.pizzaLoc.id]);
    })).toMatch(/^SALE_MOVEMENT_INVALID: movement .* does not match/);
    expect(await ok(o, { kind: 'NO_RECIPE', count: 0, parts: [[1, 'SIZE', f.menu.pizza.large, 1, largeVersion]] })).toMatch(/SALE_PART_INVALID|SALE_MOVEMENT_INVALID|SALE_CONSUMPTION_INCOMPLETE/);
  });

  it('spares: FROM_SPARE without the spare use; a Ready from a spare with another kind; a wrong source', async () => {
    const o = await large();
    const src = await large();
    expect(await ok(src)).toBeNull();
    const srcId = (await h.admin.query('SELECT id FROM sale_consumption WHERE order_line_id = $1', [src.lines[0].id])).rows[0].id as string;
    const cancelled = await h.call('Owner', 'POST', `/api/pos/orders/${src.id}/cancellations`, { scope: 'ORDER', reason: 'Left', expected_amount: '1600' },
      { 'idempotency-key': `k-${randomUUID()}` });
    expect(cancelled.statusCode, cancelled.body).toBe(201);
    const spare = cancelled.json().cancellation.lines[0].spare_id as string;
    const spareKind = { kind: 'FROM_SPARE', cause: 'SPARE', spare, source: srcId, count: 0, moves: [] as [string, string][], parts: [] as NonNullable<Write['parts']> };
    expect(await ok(o, spareKind)).toMatch(/^SALE_SPARE_INVALID: no use of spare/);
    const useSpare = async (c: PoolClient) => {
      await c.query(`INSERT INTO pos_spare_use (id, branch_id, spare_id, line_id, ready_seq, quantity, used_by)
        SELECT $1, 'branch-main', $2, l.id, l.ready_seq, 1, $3 FROM pos_order_line l WHERE l.id = $4`, [randomUUID(), spare, user('PizzaScreen'), o.lines[0].id]);
      await c.query(`UPDATE pos_spare SET status = 'USED', closed_by = $2 WHERE id = $1`, [spare, user('PizzaScreen')]);
    };
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('PizzaScreen'));
      await useSpare(c);
      await write(c, { line: o.lines[0].id, actor: user('PizzaScreen'), session: null });
    })).toMatch(/^SALE_SPARE_INVALID: this Ready came from a spare/);
    const other = await large();
    expect(await ok(other)).toBeNull();
    const otherId = (await h.admin.query('SELECT id FROM sale_consumption WHERE order_line_id = $1', [other.lines[0].id])).rows[0].id as string;
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('PizzaScreen'));
      await useSpare(c);
      await write(c, { line: o.lines[0].id, actor: user('PizzaScreen'), session: null, ...spareKind, source: otherId });
    })).toMatch(/^SPARE_SOURCE_NOT_FOUND/);
    expect(await asRuntime(async c => {
      await makeReady(c, o, user('PizzaScreen'));
      await useSpare(c);
      await write(c, { line: o.lines[0].id, actor: user('PizzaScreen'), session: null, ...spareKind });
    })).toBeNull();
  });

  it('take-back: refused before the line is back to NEW; allowed after; refused a second time; nothing else may change', async () => {
    const o = await large();
    expect(await ok(o)).toBeNull();
    const id = (await h.admin.query('SELECT id FROM sale_consumption WHERE order_line_id = $1', [o.lines[0].id])).rows[0].id as string;
    const stamp = (c: PoolClient) => c.query('UPDATE sale_consumption SET reversed_by = $2 WHERE id = $1', [id, user('PizzaScreen')]);
    const recallLine = async (c: PoolClient) => {
      await c.query(`UPDATE pos_order_line SET status = 'NEW', ready_at = NULL, ready_by = NULL WHERE order_id = $1`, [o.id]);
      await c.query(`UPDATE kds_ticket SET status = 'NEW', ready_at = NULL, ready_by = NULL WHERE order_id = $1`, [o.id]);
      await c.query(`UPDATE pos_order SET kitchen_status = 'IN_KITCHEN', ready_at = NULL WHERE id = $1`, [o.id]);
    };
    const reverse = async (c: PoolClient) => {
      for (const s of (await c.query('SELECT movement_id, item_id, location_id, quantity_base FROM sale_movement WHERE consumption_id = $1', [id])).rows) {
        const m = randomUUID();
        await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'SALE_REVERSAL', $4)`, [m, s.item_id, s.location_id, s.quantity_base]);
        await c.query(`INSERT INTO sale_movement (movement_id, branch_id, consumption_id, direction, item_id, location_id, quantity_base, reverses_movement_id)
          VALUES ($1, 'branch-main', $2, 'SALE_REVERSAL', $3, $4, $5, $6)`, [m, id, s.item_id, s.location_id, s.quantity_base, s.movement_id]);
        await c.query(`INSERT INTO stock_movement_audit (id, stock_movement_id, branch_id, actor_id, actor_role, action, after_data) VALUES ($1, $2, 'branch-main', 'x', 'OWNER', 'CREATE', '{}')`,
          [randomUUID(), m]);
      }
    };
    expect(await asRuntime(stamp)).toMatch(/^SALE_LINE_NOT_TAKEN_BACK/);
    expect(await asRuntime(async c => { await recallLine(c); await stamp(c); })).toMatch(/^SALE_CONSUMPTION_INCOMPLETE/);
    expect(await asRuntime(async c => { await recallLine(c); await stamp(c); await reverse(c); })).toBeNull();
    expect((await h.admin.query('SELECT reversed_role FROM sale_consumption WHERE id = $1', [id])).rows[0].reversed_role).toBe('STATION');
    expect(await asRuntime(stamp)).toMatch(/^SALE_CONSUMPTION_IMMUTABLE/);
    expect(await asOwner(c => c.query('UPDATE sale_consumption SET quantity = 2 WHERE id = $1', [id]))).toMatch(/^SALE_CONSUMPTION_IMMUTABLE/);
    expect(await asOwner(c => c.query('DELETE FROM sale_movement WHERE consumption_id = $1', [id]))).not.toBeNull();
  });
});

describe('D-1: Down refused with a consumption; Up / Down / Up; Up refused with an open day (17.2); Down checks the shape text (17.5)', () => {
  it('Down refused while a consumption exists (nothing changed)', async () => {
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of POS-6 refused/);
    expect((await h.admin.query(`SELECT to_regclass('sale_consumption') IS NOT NULL AS t`)).rows[0].t).toBe(true);
  }, 120_000);

  it('pre-update-check.sql names the POS-6 rule', () => {
    const text = readFileSync(new URL('../../scripts/pre-update-check.sql', import.meta.url), 'utf8');
    expect(text).toMatch(/POS-6 upgrade/);
    expect(text).toMatch(/pos_spare WHERE status = 'OPEN'/);
  });

  it('on a fresh schema: Down narrows only POS-6\'s values; Up / Down / Up identical; Down refuses a changed shape CHECK; Up refuses an open day', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `pos6mig_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const fingerprint = async () => (await admin.query(`
      SELECT 'F ' || p.proname || ' ' || pg_get_functiondef(p.oid) AS d FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1
      UNION ALL SELECT 'C ' || r.relname || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid)
        FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = $1
      UNION ALL SELECT 'T ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid JOIN pg_namespace n ON n.oid = r.relnamespace
        WHERE n.nspname = $1 AND NOT t.tgisinternal
      UNION ALL SELECT 'I ' || indexdef FROM pg_indexes WHERE schemaname = $1
      UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type FROM information_schema.columns WHERE table_schema = $1
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const def = async (table: string, constraint: string) => (await admin.query<{ d: string }>(
      'SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.conname = $2', [table, constraint])).rows[0]!.d;
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema);
      expect((await admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 70')).rows.map(r => r.name))
        .toEqual(['202612310960_accounts_late_opening_stock', '202612310950_pos_rider_return', '202612310930_activity_follow_up_calls', '202612310900_staff_record', '202612310870_activity_hide_customer_days', '202612310860_inventory_average_rate_source', '202612310850_pos_due_orders', '202612310830_accounts_purchase_stock_entries', '202612310820_pos_tax_by_payment_method', '202612310800_pos_customer_special_days', '202612310790_activity_log_read', '202612310770_inventory_supplier_payment_parts', '202612310760_pos_follow_up_call', '202612310755_pos_discount_amount_search_path', '202612310750_accounts_counter_entries', '202612310740_pos_customer_lists', '202612310735_identity_store_keeper_item_create', '202612310730_platform_sync_heartbeat', '202612310720_accounts_opening_balances', '202612310710_menu_item_preparation_time', '202612310700_pos_discount_counts_before_payment', '202612310690_pos_delivery_time_limit', '202612310680_inventory_kitchen_levels', '202612310670_identity_session_expired_reason', '202612310660_pos_customer_groups_levels', '202612310650_identity_dashboard_permissions', '202612310630_inventory_food_cost_target', '202612310620_inventory_closing_reconciliation', '202612310610_pos_halls_bookings', '202612310600_pos_complaints_reviews', '202612310500_accounts_ledger_core', '202612310450_inventory_stock_adjustment', '202612310440_inventory_stock_day_snapshot', '202612310430_inventory_station_stock_categories', '202612310420_inventory_repeating_order', '202612310410_identity_custom_roles', '202612310400_inventory_supplier_price_list', '202612310390_inventory_supplier_ledger', '202612310370_inventory_purchase_demand_return', '202612310360_menu_price_group_addons', '202612310340_pos_customer_delivery', '202612310320_menu_price_groups', '202612310300_inventory_purchase_bill', '202612310270_menu_import_kinds', '202612310250_menu_bulk_edit', '202612310230_pos_expenses_handover', '202612310200_inventory_expiry_label', '202612310160_menu_change_undo', '202612310150_pos_bank_methods', '202612310140_inventory_production', '202612310110_menu_food_timing', '202612310100_pos_counter_discount_approval', '202612310090_inventory_recipe_tools', '202612310070_inventory_wastage', '202612310060_deal_cancel_addons', '202612310050_addon_group_rules', '202612310040_inventory_prices_levels', '202612310020_inventory_batch_recipes', '202612310010_deal_option_extra', '202612300020_pos_market_delivery_unpaid_send', '202612300010_pos_rider_delivered', '202612290010_inventory_recipe_line_order_types', '202612280010_menu_variants', '202612270010_pos_order_drafts', '202612260010_pos_remarks', '202612250010_pos_waiter_covers', '202612240010_pos_order_types_reference',
          '202612230010_pos_customer_address_book', REMOVE_PURCHASER, MIGRATION]);
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
      const full = await fingerprint();
      const types = await def('stock_movement', 'stock_movement_movement_type_check');
      const roles = await def('stock_movement_audit', 'stock_movement_audit_actor_role_check');
      await runAuthoritativeMigrateDown(connectionString, schema);
      const without = await fingerprint();
      expect(await def('stock_movement', 'stock_movement_movement_type_check')).toBe(types.replace(", 'SALE'::text, 'SALE_REVERSAL'::text", ''));
      expect(await def('stock_movement_audit', 'stock_movement_audit_actor_role_check')).toBe(roles.replace(", 'STATION'::text", ''));
      expect(await def('stock_movement', 'stock_movement_check')).not.toMatch(/SALE/);
      expect((await admin.query(`SELECT to_regclass('sale_consumption') AS t`)).rows[0].t).toBeNull();
      await runAuthoritativeMigrate(connectionString, schema, '1');
      expect(await fingerprint()).toEqual(full);
      // 17.5: a shape CHECK changed by someone else -> Down refused.
      await admin.query(`ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check`);
      await admin.query(`ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (quantity_delta <> 0)`);
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/not the POS-6 definition/);
      await admin.query(`ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check`);
      await admin.query(`ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
        (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL) OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
        OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'PRODUCTION_OUTPUT', 'SALE_REVERSAL') AND quantity_delta > 0 AND reason IS NULL)
        OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'PRODUCTION_REVERSAL', 'SALE') AND quantity_delta < 0 AND reason IS NULL))`);
      expect(await fingerprint()).toEqual(full);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await fingerprint()).toEqual(without);
      // 17.2: an OPEN business day -> Up refused, nothing applied.
      const owner = await insertOwnerOnOldSchema(admin, 'branch-main', 'pos6-down-password-1');
      await admin.query(`INSERT INTO pos_business_day (id, branch_id, business_date, opened_by) VALUES ($1, 'branch-main', CURRENT_DATE, $2)`, [randomUUID(), owner.id]);
      await expect(runAuthoritativeMigrate(connectionString, schema, '1')).rejects.toThrow(/POS-6 update refused: a business day or a spare is open/);
      expect((await admin.query(`SELECT to_regclass('sale_consumption') AS t`)).rows[0].t).toBeNull();
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 300_000);
});
