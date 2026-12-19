import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES } from '../../src/identity/domain/user.js';
import { appendOutboxEvent } from '../../src/platform/outbox/outbox-writer.js';
import { raiseMenuVersion } from '../../src/pos/persistence/menu-version.js';
import { createHarness } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * RCP-1 / PRD-0 database rules (docs/engineering/rcp-1-prd-0-contract.md 2.2,
 * 2.6, 13.1, 13.2 items 18, 22, 23): every statement as the runtime role with
 * the shipped grants unless marked "as owner"; the value-list helpers; Down /
 * Up with its refusals; two races. A representative subset of the
 * Architect's 162 single-transaction checks (each rule family at least once).
 */
const MIGRATION = '202612160030_inventory_recipes_production';
const h = createHarness('rcp1db');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('Screen', 'STATION', { department: f.menu.pizzaDept });
}, 120_000);
afterAll(() => h.tearDown());

/** One runtime transaction; the error message, or null when it committed. */
async function asRuntime(work: (client: PoolClient) => Promise<unknown>): Promise<string | null> {
  const client = await h.runtime.connect();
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
async function asOwner(work: (client: PoolClient) => Promise<unknown>): Promise<string | null> {
  const client = await h.admin.connect();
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

const recipeFor = async (c: PoolClient, target: string) => {
  const kind = (await c.query('SELECT target_kind FROM pos_menu_recipe_target WHERE target_id = $1', [target])).rows[0].target_kind;
  await c.query(`INSERT INTO menu_recipe (id, branch_id, target_kind, menu_item_size_id, menu_addon_id) VALUES ($1, 'branch-main', $2, $3, $4)
                 ON CONFLICT (target_id) DO NOTHING`, [randomUUID(), kind, kind === 'SIZE' ? target : null, kind === 'ADDON' ? target : null]);
  return (await c.query('SELECT id FROM menu_recipe WHERE target_id = $1', [target])).rows[0].id as string;
};
const insertVersion = (c: PoolClient, recipe: string, v: { id?: string; status: string; by: string; needs: boolean; lines?: number; base?: string | null; note?: string | null }) =>
  c.query(`INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval)
           VALUES ($1, 'branch-main', $2, $3, $4, $5, $6, $7, $8)`,
  [v.id ?? randomUUID(), recipe, v.status, v.base ?? null, v.lines ?? 0, v.note ?? null, v.by, v.needs]);
const user = (k: string) => h.users[k]!.id;

describe('recipe rules in the database (2.2 part 3)', () => {
  it('roles are stamped from app_user (M-1): a role column named by the runtime is refused; the approval rule follows the user row', async () => {
    expect(await asRuntime(async c => {
      const r = await recipeFor(c, f.menu.pizza.medium);
      await c.query(`INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, line_count, proposed_by, proposed_role, needs_approval)
                     VALUES ($1, 'branch-main', $2, 'ACTIVE', 0, $3, 'OWNER', false)`, [randomUUID(), r, user('Head')]);
    })).toMatch(/permission denied/);
    // A Kitchen head's version that claims no approval -> RECIPE_APPROVAL_RULE; a Manager's first that claims approval -> same.
    expect(await asRuntime(async c => insertVersion(c, await recipeFor(c, f.menu.pizza.medium), { status: 'ACTIVE', by: user('Head'), needs: false })))
      .toMatch(/RECIPE_APPROVAL_RULE/);
    expect(await asRuntime(async c => insertVersion(c, await recipeFor(c, f.menu.pizza.medium), { status: 'PENDING', by: user('Manager'), needs: true })))
      .toMatch(/RECIPE_APPROVAL_RULE/);
    // As owner, a forged proposed_role OWNER for the Kitchen head is overwritten -> still the approval rule.
    expect(await asOwner(async c => {
      const r = await recipeFor(c, f.menu.pizza.medium);
      await c.query(`INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, line_count, proposed_by, proposed_role, needs_approval)
                     VALUES ($1, 'branch-main', $2, 'ACTIVE', 0, $3, 'OWNER', false)`, [randomUUID(), r, user('Head')]);
    })).toMatch(/RECIPE_APPROVAL_RULE/);
    for (const k of ['Screen', 'OtherBranch']) {
      if (k === 'OtherBranch' && !h.users.OtherBranch) await h.addUser('OtherBranch', 'MANAGER', { branch: 'branch-other' });
      expect(await asRuntime(async c => insertVersion(c, await recipeFor(c, f.menu.pizza.medium), { status: 'ACTIVE', by: user(k), needs: false })))
        .toMatch(/ACTOR_INVALID/);
    }
  });

  it('lines only with their version, exactly line_count at COMMIT; base quantity, factor and base unit stamped; plain text; no successor; insert-only', async () => {
    const v = randomUUID();
    expect(await asRuntime(async c => {
      const r = await recipeFor(c, f.menu.sevenUp.size);
      await insertVersion(c, r, { id: v, status: 'ACTIVE', by: user('Owner'), needs: false, lines: 2 });
      await c.query(`INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, pack_variant_id, quantity) VALUES ($1, 'branch-main', $2, 1, $3, $4, 0.1)`,
        [randomUUID(), v, f.cheese.id, f.cheeseBlock]);
    })).toMatch(/must have exactly 2 lines/);
    const saved = randomUUID();
    expect(await asRuntime(async c => {
      const r = await recipeFor(c, f.menu.sevenUp.size);
      await insertVersion(c, r, { id: saved, status: 'ACTIVE', by: user('Owner'), needs: false, lines: 1 });
      await c.query(`INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, pack_variant_id, quantity) VALUES ($1, 'branch-main', $2, 1, $3, $4, 0.08)`,
        [randomUUID(), saved, f.cheese.id, f.cheeseBlock]);
    })).toBeNull();
    const stored = (await h.admin.query(`SELECT trim_scale(conversion_factor)::text AS f, trim_scale(quantity_base)::text AS b, base_uom_id FROM menu_recipe_line WHERE version_id = $1`, [saved])).rows[0];
    expect(stored).toEqual({ f: '2', b: '0.16', base_uom_id: (await h.admin.query('SELECT base_uom_id FROM item_master WHERE id = $1', [f.cheese.id])).rows[0].base_uom_id });
    expect(await asRuntime(c => c.query(`INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, quantity) VALUES ($1, 'branch-main', $2, 2, $3, 1)`,
      [randomUUID(), saved, f.oil.id]))).toMatch(/only together with their new version/);
    expect(await asRuntime(c => c.query(`UPDATE menu_recipe_version SET status = 'REPLACED' WHERE id = $1`, [saved]))).toMatch(/RECIPE_NO_SUCCESSOR/);
    expect(await asRuntime(c => c.query(`UPDATE menu_recipe_version SET change_note = 'x y z' WHERE id = $1`, [saved]))).toMatch(/permission denied/);
    expect(await asOwner(c => c.query(`UPDATE menu_recipe_version SET change_note = 'x y z' WHERE id = $1`, [saved]))).toMatch(/never changes/);
    expect(await asOwner(c => c.query('DELETE FROM menu_recipe_line WHERE version_id = $1', [saved]))).not.toBeNull();
    expect(await asRuntime(c => c.query('DELETE FROM menu_recipe WHERE target_id = $1', [f.menu.sevenUp.size]))).toMatch(/permission denied/);
    expect(await asRuntime(async c => insertVersion(c, await recipeFor(c, f.menu.sevenUp.size),
      { status: 'PENDING', by: user('Manager'), needs: true, base: saved, note: `Note ${String.fromCodePoint(0x202e)} here` }))).toMatch(/plain_text/);
    expect(await asRuntime(async c => insertVersion(c, await recipeFor(c, f.menu.sevenUp.size),
      { status: 'PENDING', by: user('Manager'), needs: true, base: null, note: 'stale base' }))).toMatch(/RECIPE_BASE_STALE/);
    // A deal size has no recipe (FK with size_item_kind = 'ITEM').
    expect(await asRuntime(c => c.query(`INSERT INTO menu_recipe (id, branch_id, target_kind, menu_item_size_id) VALUES ($1, 'branch-main', 'SIZE', $2)`,
      [randomUUID(), f.menu.deal.size]))).toMatch(/menu_recipe_size/);
  });

  it('decisions: only an active Owner of the branch decides, never his own; only the proposer withdraws (stamped roles)', async () => {
    const r = (await h.admin.query('SELECT id FROM menu_recipe WHERE target_id = $1', [f.menu.sevenUp.size])).rows[0].id;
    const base = (await h.admin.query(`SELECT id FROM menu_recipe_version WHERE recipe_id = $1 AND status = 'ACTIVE'`, [r])).rows[0].id;
    const pending = randomUUID();
    expect(await asRuntime(async c => {
      await insertVersion(c, r, { id: pending, status: 'PENDING', by: user('Manager'), needs: true, base, lines: 0, note: 'Uses no stock now' });
    })).toBeNull();
    expect(await asRuntime(c => c.query(`UPDATE menu_recipe_version SET status = 'ACTIVE', decided_by = $2 WHERE id = $1`, [pending, user('Manager')])))
      .toMatch(/RECIPE_DECIDER_NOT_OWNER/);
    expect(await asRuntime(c => c.query(`UPDATE menu_recipe_version SET status = 'REJECTED', decided_by = $2 WHERE id = $1`, [pending, user('Head')])))
      .toMatch(/RECIPE_DECIDER_NOT_OWNER/);
    expect(await asRuntime(c => c.query(`UPDATE menu_recipe_version SET status = 'WITHDRAWN', decided_by = $2 WHERE id = $1`, [pending, user('Owner')])))
      .toMatch(/RECIPE_NOT_YOUR_CHANGE/);
    expect(await asRuntime(c => c.query(`UPDATE menu_recipe_version SET status = 'ACTIVE', decided_by = $2, decided_role = 'OWNER' WHERE id = $1`,
      [pending, user('Manager')]))).toMatch(/permission denied/);
    expect(await asRuntime(c => c.query(`UPDATE menu_recipe_version SET status = 'WITHDRAWN', decided_by = $2 WHERE id = $1`, [pending, user('Manager')])))
      .toBeNull();
    expect((await h.admin.query('SELECT decided_role FROM menu_recipe_version WHERE id = $1', [pending])).rows[0].decided_role).toBe('MANAGER');
    // The audit row: actor checked, role stamped, one per action, the session the actor's own (MINOR-2, 3b N-1, N-2).
    const audit = (actor: string, action: string, session: string | null = null) => asRuntime(c => c.query(
      `INSERT INTO menu_recipe_audit (id, branch_id, version_id, recipe_id, action, actor_id, session_id, after_data)
       VALUES ($1, 'branch-main', $2, $3, $4, $5, $6, '{}')`, [randomUUID(), pending, r, action, actor, session]));
    expect(await audit(user('Owner'), 'WITHDRAW')).toMatch(/AUDIT_ACTOR_MISMATCH/);
    expect(await audit(user('Manager'), 'REJECT')).toMatch(/AUDIT_ACTION_MISMATCH/);
    expect(await audit(user('Manager'), 'WITHDRAW', randomUUID())).toMatch(/AUDIT_ACTOR_MISMATCH: the session/);
    expect(await asRuntime(c => c.query(
      `INSERT INTO menu_recipe_audit (id, branch_id, version_id, recipe_id, action, actor_id, actor_role, after_data) VALUES ($1, 'branch-main', $2, $3, 'WITHDRAW', $4, 'OWNER', '{}')`,
      [randomUUID(), pending, r, user('Manager')]))).toMatch(/permission denied/);
    const own = (await h.admin.query('SELECT id FROM user_session WHERE user_id = $1 LIMIT 1', [user('Manager')])).rows[0].id;
    expect(await audit(user('Manager'), 'WITHDRAW', own)).toBeNull();
    expect(await audit(user('Manager'), 'WITHDRAW')).toMatch(/menu_recipe_audit_one_per_action/);
    expect((await h.admin.query(`SELECT actor_role FROM menu_recipe_audit WHERE version_id = $1`, [pending])).rows).toEqual([{ actor_role: 'MANAGER' }]);
  });

  it('item_master: an item in a recipe in force can neither be switched off nor get another base unit; an item in no recipe can', async () => {
    expect(await asOwner(c => c.query('UPDATE item_master SET active = false WHERE id = $1', [f.cheese.id]))).toMatch(/ITEM_IN_ACTIVE_RECIPE.*active status/);
    const pcs = (await h.admin.query('SELECT base_uom_id FROM item_master WHERE id = $1', [f.dough.id])).rows[0].base_uom_id;
    expect(await asOwner(c => c.query('UPDATE item_master SET base_uom_id = $2 WHERE id = $1', [f.cheese.id, pcs]))).toMatch(/ITEM_IN_ACTIVE_RECIPE.*base unit/);
    expect(await asOwner(async c => {
      await c.query('UPDATE item_master SET active = false WHERE id = $1', [f.oil.id]);
      throw new Error('rolled back');
    })).toBe('rolled back');
  });
});

describe('batch rules in the database (2.2 part 6)', () => {
  const movement = (c: PoolClient, id: string, item: string, location: string, type: string, delta: string) => c.query(
    `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, $4, $5)`, [id, item, location, type, delta]);
  const batch = (c: PoolClient, b: { movement: string; by: string; location?: string; item?: string; quantity?: string; session?: string | null }) => c.query(
    `INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, quantity, stock_movement_id, request_key, request_hash, recorded_by, session_id)
     VALUES ($1, 'branch-main', 'BATCH', $2, $3, $4, $5, $6, $7, $8, $9)`,
    [randomUUID(), b.location ?? f.upper.id, b.item ?? f.dough.id, b.quantity ?? '5', b.movement, `k-${randomUUID()}`, 'a'.repeat(64), b.by, b.session ?? null]);

  it('a Kitchen login only at its main kitchen; the movement must match; every production movement is linked at COMMIT; sessions; insert-only', async () => {
    const m = randomUUID();
    expect(await asRuntime(async c => {
      await movement(c, m, f.dough.id, f.lower.id, 'PRODUCTION_OUTPUT', '5');
      await batch(c, { movement: m, by: user('Upper'), location: f.lower.id });
    })).toMatch(/BATCH_NOT_YOUR_KITCHEN/);
    expect(await asRuntime(async c => {
      const id = randomUUID();
      await movement(c, id, f.dough.id, f.upper.id, 'PRODUCTION_OUTPUT', '4');
      await batch(c, { movement: id, by: user('Upper') });
    })).toMatch(/names its own production movement/);
    expect(await asRuntime(c => movement(c, randomUUID(), f.dough.id, f.upper.id, 'PRODUCTION_OUTPUT', '5'))).toMatch(/not linked to a batch/);
    expect(await asRuntime(c => movement(c, randomUUID(), f.dough.id, f.upper.id, 'PRODUCTION_REVERSAL', '5'))).toMatch(/stock_movement_check/);
    const other = (await h.admin.query('SELECT id FROM user_session WHERE user_id = $1 LIMIT 1', [user('Manager')])).rows[0].id;
    expect(await asRuntime(async c => {
      const id = randomUUID();
      await movement(c, id, f.dough.id, f.upper.id, 'PRODUCTION_OUTPUT', '5');
      await batch(c, { movement: id, by: user('Upper'), session: other });
    })).toMatch(/ACTOR_INVALID: the session/);
    expect(await asRuntime(async c => {
      const id = randomUUID();
      await movement(c, id, f.chicken.id, f.upper.id, 'PRODUCTION_OUTPUT', '5');
      await batch(c, { movement: id, by: user('Upper'), item: f.chicken.id });
    })).toMatch(/APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY/);
    expect(await asRuntime(async c => {
      const id = randomUUID();
      await movement(c, id, f.dough.id, f.upper.id, 'PRODUCTION_OUTPUT', '5');
      await c.query(`INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, quantity, stock_movement_id, request_key, request_hash, recorded_by, recorded_role)
                     VALUES ($1, 'branch-main', 'BATCH', $2, $3, 5, $4, 'k-role', $5, $6, 'MANAGER')`, [randomUUID(), f.upper.id, f.dough.id, id, 'a'.repeat(64), user('Upper')]);
    })).toMatch(/permission denied/);
    const own = (await h.admin.query('SELECT id FROM user_session WHERE user_id = $1 LIMIT 1', [user('Upper')])).rows[0].id;
    expect(await asRuntime(async c => {
      const id = randomUUID();
      await movement(c, id, f.dough.id, f.upper.id, 'PRODUCTION_OUTPUT', '5');
      await batch(c, { movement: id, by: user('Upper'), session: own });
    })).toBeNull();
    // Mahir 5.4 grants UPDATE of a draft's columns; a PRD-0 row (no mode) is still never changed.
    expect(await asRuntime(c => c.query(`UPDATE production_batch SET note = 'x' WHERE recorded_by = $1`, [user('Upper')]))).toMatch(/PRODUCTION_NOT_DRAFT/);
    expect(await asOwner(c => c.query(`DELETE FROM production_batch WHERE recorded_by = $1`, [user('Upper')]))).not.toBeNull();
  });
});

describe('values (13.2 item 22) and the value-list helpers (MINOR-1, 3b N-4)', () => {
  const listOf = async (table: string, con: string) => {
    const def = (await h.admin.query('SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2', [table, con])).rows[0].d as string;
    return [...def.matchAll(/'([^']*)'::text/g)].map(m => m[1]);
  };

  it('RECIPE_CHANGE, PRODUCTION_OUTPUT, PRODUCTION_REVERSAL are in their lists; the audit actor_role lists = ROLES without STATION', async () => {
    for (const [table, con] of [['outbox_event', 'outbox_event_entity_type_check'], ['notification', 'notification_entity_type_check'],
      ['notification_action', 'notification_action_entity_type_check']]) {
      expect(await listOf(table!, con!)).toContain('RECIPE_CHANGE');
    }
    expect(await listOf('stock_movement', 'stock_movement_movement_type_check')).toEqual(expect.arrayContaining(['PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL']));
    for (const table of ['menu_recipe_audit', 'production_audit']) {
      expect((await listOf(table, `${table}_actor_role_check`)).sort()).toEqual(ROLES.filter(r => r !== 'STATION').sort());
    }
    expect(await h.count(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE '%_not_station' AND conrelid IN
      ('menu_recipe_version'::regclass, 'production_batch'::regclass)`)).toBe(3);
  });

  it('the migration\'s helpers keep every value byte for byte, refuse non-lists, NULL / empty / absent values', async () => {
    const sql = readFileSync(resolve('migrations', `${MIGRATION}.sql`), 'utf8');
    const up = sql.split('-- Down Migration')[0]!;
    const down = sql.split('-- Down Migration')[1]!;
    const fn = (text: string, name: string) => {
      const start = text.indexOf(`CREATE OR REPLACE FUNCTION pg_temp.${name}(`);
      return text.slice(start, text.indexOf('END $$;', start) + 'END $$;'.length);
    };
    const client = await h.admin.connect();
    try {
      for (const definition of [fn(up, 'rcp1_list_values'), fn(up, 'rcp1_widen'), fn(down, 'rcp1_narrow')]) await client.query(definition);
      const run = async (statement: string) => {
        try { await client.query(statement); return null; } catch (error) { return (error as Error).message; }
      };
      await client.query(`CREATE TEMP TABLE vl (v text CONSTRAINT vl_v_check CHECK (v IN ('O''X', '', 'a b,c', '-')), n int CONSTRAINT vl_n_check CHECK (n IN (1, 2)))`);
      await client.query(`INSERT INTO vl (v) VALUES ('O''X'), (''), ('a b,c')`);
      expect((await client.query(`SELECT pg_temp.rcp1_list_values('vl', 'vl_v_check', 'v') AS v`)).rows[0].v).toEqual(["O'X", '', 'a b,c', '-']);
      expect(await run(`SELECT pg_temp.rcp1_widen('vl', 'vl_v_check', 'v', ARRAY['NEW'])`)).toBeNull();
      expect((await client.query(`SELECT pg_temp.rcp1_list_values('vl', 'vl_v_check', 'v') AS v`)).rows[0].v).toEqual(["O'X", '', 'a b,c', '-', 'NEW']);
      expect(await run(`INSERT INTO vl (v) VALUES ('NEW2')`)).toMatch(/vl_v_check/);
      expect(await run(`SELECT pg_temp.rcp1_widen('vl', 'vl_v_check', 'v', ARRAY['NEW'])`)).toMatch(/already allows/);
      expect(await run(`SELECT pg_temp.rcp1_widen('vl', 'vl_v_check', 'v', NULL)`)).toMatch(/must be given/);
      expect(await run(`SELECT pg_temp.rcp1_widen('vl', 'vl_v_check', 'v', ARRAY[]::text[])`)).toMatch(/must be given/);
      expect(await run(`SELECT pg_temp.rcp1_widen('vl', 'vl_v_check', 'v', ARRAY[NULL::text])`)).toMatch(/must be given/);
      expect(await run(`SELECT pg_temp.rcp1_list_values('vl', 'vl_n_check', 'n')`)).toMatch(/not a plain value list/);
      expect(await run(`SELECT pg_temp.rcp1_list_values('vl', 'vl_v_check', 'n')`)).toMatch(/not a plain value list/);
      expect(await run(`SELECT pg_temp.rcp1_list_values('vl', 'missing_check', 'v')`)).toMatch(/not found/);
      expect(await run(`SELECT pg_temp.rcp1_narrow('vl', 'vl_v_check', 'v', ARRAY['ABSENT'])`)).toMatch(/does not allow/);
      expect(await run(`SELECT pg_temp.rcp1_narrow('vl', 'vl_v_check', 'v', NULL)`)).toMatch(/must be given/);
      expect(await run(`SELECT pg_temp.rcp1_narrow('vl', 'vl_v_check', 'v', ARRAY['NEW', '-'])`)).toBeNull();
      expect((await client.query(`SELECT pg_temp.rcp1_list_values('vl', 'vl_v_check', 'v') AS v`)).rows[0].v).toEqual(["O'X", '', 'a b,c']);
      expect(await run(`SELECT pg_temp.rcp1_narrow('vl', 'vl_v_check', 'v', ARRAY['O''X', '', 'a b,c'])`)).toMatch(/empty|violated/);
      expect(await run(`SELECT pg_temp.rcp1_narrow('vl', 'vl_v_check', 'v', ARRAY['O''X', ''])`)).toMatch(/violated/);
      expect(await run(`SELECT pg_temp.rcp1_narrow('vl', 'vl_v_check', 'v', ARRAY['O''X'])`)).toMatch(/violated/);
    } finally {
      await client.query('DROP TABLE IF EXISTS vl').catch(() => undefined);
      client.release(true);
    }
  });
});

describe('races (2.6 C1, C5)', () => {
  it('C1: two first versions of one size at once -> one in force, the other 409 RECIPE_CHANGED', async () => {
    const target = f.menu.mango.size;
    const body = (q: string) => ({ base_version_id: null, lines: [{ item_id: f.oil.id, pack_variant_id: null, quantity: q }] });
    const [a, b] = await Promise.all([
      h.call('Manager', 'PUT', `/api/inventory/recipes/${target}`, body('0.1'), key()),
      h.call('Owner', 'PUT', `/api/inventory/recipes/${target}`, body('0.2'), key()),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect([a, b].find(r => r.statusCode === 409)!.json().error).toBe('RECIPE_CHANGED');
    expect(await h.count(`SELECT count(*) AS n FROM menu_recipe_version v JOIN menu_recipe r ON r.id = v.recipe_id WHERE r.target_id = $1`, [target])).toBe(1);
  });

  it('C5: two reversals of one batch at once -> one REVERSAL, the other 409 BATCH_ALREADY_REVERSED', async () => {
    // A PRD-0-shaped batch (its entry route is gone with Mahir 5.4; no 5.4 data, so the RCP-1 Down test below still reaches RCP-1).
    const batch = { id: randomUUID() };
    expect(await asRuntime(async c => {
      const m = randomUUID();
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'PRODUCTION_OUTPUT', 4)`,
        [m, f.sauce.id, f.upper.id]);
      await c.query(`INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, quantity, stock_movement_id, request_key, request_hash, recorded_by)
        VALUES ($1, 'branch-main', 'BATCH', $2, $3, 4, $4, $5, $6, $7)`, [batch.id, f.upper.id, f.sauce.id, m, `k-${randomUUID()}`, 'a'.repeat(64), user('Upper')]);
    })).toBeNull();
    const [a, b] = await Promise.all(['Upper', 'Manager'].map(who =>
      h.call(who, 'POST', `/api/inventory/productions/${batch.id}/reverse`, { reason: 'Double entry' }, key())));
    expect([a!.statusCode, b!.statusCode].sort()).toEqual([201, 409]);
    expect([a, b].find(r => r!.statusCode === 409)!.json().error).toBe('BATCH_ALREADY_REVERSED');
    expect(await h.count(`SELECT count(*) AS n FROM production_batch WHERE reversal_of = $1`, [batch.id])).toBe(1);
  });
});

describe(`Down / Up of ${MIGRATION} (2.6, 13.2 item 18)`, () => {
  async function fingerprint(admin: Pool, schema: string): Promise<string[]> {
    return (await admin.query(`
      SELECT 'F ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || pg_get_functiondef(p.oid) AS d
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1
      UNION ALL SELECT 'C ' || r.relname || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid)
        FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = $1
      UNION ALL SELECT 'T ' || pg_get_triggerdef(t.oid)
        FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = $1 AND NOT t.tgisinternal
      UNION ALL SELECT 'I ' || indexdef FROM pg_indexes WHERE schemaname = $1
      UNION ALL SELECT 'V ' || table_name FROM information_schema.views WHERE table_schema = $1
      UNION ALL SELECT 'S ' || sequence_name FROM information_schema.sequences WHERE sequence_schema = $1
      UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '')
        FROM information_schema.columns WHERE table_schema = $1
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
  }

  it('Down refuses while recipes exist (this harness schema) and changes nothing', async () => {
    // Later slices (PUR-1 202612170010 …, no data of their own here) are rolled back first and re-applied after: this Down test is of RCP-1 itself.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/recipes exist and are never deleted/);
    expect(await h.count(`SELECT count(*) AS n FROM pgmigrations WHERE name = '${MIGRATION}'`)).toBe(1);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
  }, 120_000);

  it('Down restores the earlier schema exactly and the permissions; Up again; Down refuses with each kind of RCP-1 / PRD-0 record', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `rcp1down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const perms = async () => Number((await admin.query('SELECT count(*) AS n FROM role_permission')).rows[0].n);
    /** Test-only clean-up in a disposable schema: the schema owner bypasses the no-delete triggers for one batch. */
    const purge = async (statements: string[]) => {
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL session_replication_role = replica');
        for (const statement of statements) await client.query(statement);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    };
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      // Up to POS-4 (node-pg-migrate's count: the migrations up to and including it).
      const upToPos4 = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql')).sort().indexOf('202612150010_pos_riders_delivery.sql') + 1;
      await runAuthoritativeMigrate(connectionString, schema, String(upToPos4));
      const before = await fingerprint(admin, schema);
      expect(await perms()).toBe(97);
      // `up 1` applies RCP-1 only (later slices, PUR-1 202612170010 …, stay out of this schema).
      await runAuthoritativeMigrate(connectionString, schema, '1');
      expect(await perms()).toBe(102);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await perms()).toBe(97);
      expect(await fingerprint(admin, schema)).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, '1');
      // Fixture as owner: a user, a kitchen, a WIP item.
      const owner = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'owner.down', 'Owner', 'OWNER', 'b', 'scrypt$1$1$1$YQ==$YQ==')`, [owner]);
      const uom = randomUUID();
      await admin.query(`INSERT INTO uom_master (id, name, unit_type) VALUES ($1, 'pcs-down', 'COUNT')`, [uom]);
      const item = (await admin.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, 'b', 'Dough', 'WIP_SEMI_FINISHED', $2, 'X') RETURNING id`,
        [randomUUID(), uom])).rows[0].id;
      const kitchen = randomUUID();
      await admin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'b', 'K', 'KITCHEN')`, [kitchen]);
      const refuses = async (pattern: RegExp) => {
        await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(pattern);
        expect(await perms()).toBe(102);
      };
      // A batch.
      const movement = randomUUID();
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'PRODUCTION_OUTPUT', 1)`, [movement, item, kitchen]);
        await client.query(`INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, quantity, stock_movement_id, request_key, request_hash, recorded_by)
                            VALUES ($1, 'b', 'BATCH', $2, $3, 1, $4, 'k', $5, $6)`, [randomUUID(), kitchen, item, movement, 'a'.repeat(64), owner]);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      await refuses(/batches exist and are never deleted/);
      await purge(['DELETE FROM production_batch', 'DELETE FROM stock_movement_audit', 'DELETE FROM stock_movement']);
      // A linked department.
      const department = randomUUID();
      const linkClient = await admin.connect();
      try {
        await linkClient.query('BEGIN');
        await raiseMenuVersion(linkClient, 'b');
        await linkClient.query(`INSERT INTO pos_department (id, branch_id, name, stock_location_id) VALUES ($1, 'b', 'Pizza', $2)`, [department, kitchen]);
        await linkClient.query('COMMIT');
      } finally {
        linkClient.release();
      }
      await refuses(/departments are linked to stock locations/);
      await purge([`UPDATE pos_department SET stock_location_id = NULL`]);
      // A recipe notification.
      const outbox = await admin.connect();
      try {
        await appendOutboxEvent(outbox, { eventType: 'recipe.change_approval_resolved', branchId: 'b', entityType: 'RECIPE_CHANGE', entityId: randomUUID(),
          locationId: null, facts: {}, dedupeKey: `down-${randomUUID()}`, actorId: owner });
      } finally {
        outbox.release();
      }
      await refuses(/recipe notifications exist/);
      await purge([`DELETE FROM outbox_event WHERE entity_type = 'RECIPE_CHANGE'`]);
      // A per-user override of a new code.
      await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'recipe.view', 'GRANT', $1)`, [owner]);
      await refuses(/per-user overrides of the new permissions exist/);
      await purge(['DELETE FROM user_permission_override']);
      // Nothing of RCP-1 left: Down succeeds.
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await perms()).toBe(97);
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 300_000);
});
