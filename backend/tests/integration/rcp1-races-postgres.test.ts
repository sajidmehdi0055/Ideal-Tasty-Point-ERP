import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * RCP-1 / PRD-0 races of docs/engineering/rcp-1-prd-0-contract.md 2.6 (QA M2,
 * section 21), repeatable: a schema-owner session takes the lock both
 * requests need (the recipe's advisory lock, the stock pair's advisory lock,
 * the item row), the requests are started one after the other and the test
 * waits until PostgreSQL shows each of them blocked behind that session
 * (pg_blocking_pids, transitively), then the holder commits. So both
 * requests have passed every check before the lock and really contend, in a
 * known order, every run.
 */
const h = createHarness('rcp1race');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
}, 120_000);
afterAll(() => h.tearDown());

type Reply = Awaited<ReturnType<typeof h.call>>;
const line = (item_id: string, quantity: string) => ({ item_id, pack_variant_id: null, quantity });
const save = (who: string, target: string, body: Record<string, unknown>) => h.call(who, 'PUT', `/api/inventory/recipes/${target}`, body, key());

/** Holds a lock in a schema-owner transaction until `release`. */
async function holdLock(sql: string, params: unknown[]) {
  const client: PoolClient = await h.admin.connect();
  await client.query('BEGIN');
  await client.query(sql, params);
  const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
  return {
    pid,
    release: async () => {
      await client.query('COMMIT');
      client.release();
    },
  };
}

/** Waits until `count` backends are blocked, directly or through each other, behind `holder`. */
async function waitBlocked(holder: number, count: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const rows = (await h.admin.query<{ pid: number; blockers: number[] }>(
      'SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0',
    )).rows;
    const behind = new Set<number>([holder]);
    for (let grown = true; grown;) {
      grown = false;
      for (const row of rows) {
        if (!behind.has(row.pid) && row.blockers.some(pid => behind.has(pid))) {
          behind.add(row.pid);
          grown = true;
        }
      }
    }
    if (behind.size - 1 >= count) return;
    if (Date.now() > deadline) throw new Error(`only ${behind.size - 1} of ${count} requests are blocked behind the holder`);
    await sleep(10);
  }
}

/** Starts `first`, waits until it blocks, starts `second`, waits until both block, releases the lock; both replies. */
async function race(lock: { pid: number; release: () => Promise<void> }, first: () => Promise<Reply>, second: () => Promise<Reply>) {
  const a = first();
  await waitBlocked(lock.pid, 1);
  const b = second();
  await waitBlocked(lock.pid, 2);
  await lock.release();
  return Promise.all([a, b]);
}

const recipeLock = (recipeId: string) => holdLock("SELECT pg_advisory_xact_lock(hashtextextended('menu_recipe:' || $1::text, 0))", [recipeId]);
const recipeOf = async (target: string) => (await h.admin.query<{ id: string }>('SELECT id FROM menu_recipe WHERE target_id = $1', [target])).rows[0]!.id;
const statusOf = async (versionId: string) => (await h.admin.query<{ status: string }>('SELECT status FROM menu_recipe_version WHERE id = $1', [versionId])).rows[0]!.status;

describe('recipe races (2.6 C1, C2, C9, C12)', () => {
  it('C1: two first versions of one size -> the first in force, the second 409 RECIPE_CHANGED; one version', async () => {
    const target = f.menu.mango.size;
    // The head exists (as step 3 would make it), without a version; both saves then queue on the recipe lock.
    await h.admin.query(`INSERT INTO menu_recipe (id, branch_id, target_kind, menu_item_size_id) VALUES ($1, 'branch-main', 'SIZE', $2)`, [randomUUID(), target]);
    const lock = await recipeLock(await recipeOf(target));
    const [manager, owner] = await race(lock,
      () => save('Manager', target, { base_version_id: null, lines: [line(f.oil.id, '0.1')] }),
      () => save('Owner', target, { base_version_id: null, lines: [line(f.oil.id, '0.2')] }));
    expect([manager.statusCode, manager.json().outcome]).toEqual([200, 'ACTIVE']);
    expect([owner.statusCode, owner.json().error]).toEqual([409, 'RECIPE_CHANGED']);
    expect(owner.json().current.active.id).toBe(manager.json().version.id);
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe_version WHERE recipe_id = $1', [await recipeOf(target)])).toBe(1);
  });

  it('C9: a Kitchen head and a Manager propose a change at once -> one waits, the other 409 RECIPE_CHANGE_PENDING', async () => {
    const target = f.menu.pizza.large;
    const v1 = (await save('Owner', target, { base_version_id: null, lines: [line(f.cheese.id, '0.15')] })).json().version.id as string;
    const lock = await recipeLock(await recipeOf(target));
    const [head, manager] = await race(lock,
      () => save('Head', target, { base_version_id: v1, lines: [line(f.cheese.id, '0.18')], change_note: 'More cheese' }),
      () => save('Manager', target, { base_version_id: v1, lines: [line(f.cheese.id, '0.2')], change_note: 'Even more cheese' }));
    expect([head.statusCode, head.json().outcome]).toEqual([200, 'PENDING']);
    expect([manager.statusCode, manager.json().error]).toEqual([409, 'RECIPE_CHANGE_PENDING']);
    expect(await h.count(`SELECT count(*) AS n FROM menu_recipe_version WHERE recipe_id = $1 AND status = 'PENDING'`, [await recipeOf(target)])).toBe(1);
    // Leave no waiting change for the next test.
    await h.ok('Head', 'POST', `/api/inventory/recipe-versions/${head.json().version.id}/withdraw`, {}, 200);
  });

  it('C2: the Owner approves while the proposer withdraws, both orders -> the first wins, the second 409 ALREADY_DECIDED', async () => {
    const target = f.menu.pizza.large;
    const propose = async (quantity: string) => {
      const inForce = (await h.ok('Manager', 'GET', `/api/inventory/recipes/${target}`, undefined, 200)).json().active.id as string;
      const reply = await save('Manager', target, { base_version_id: inForce, lines: [line(f.cheese.id, quantity)], change_note: `To ${quantity}` });
      expect(reply.json().outcome).toBe('PENDING');
      return reply.json().version.id as string;
    };
    const approve = (id: string) => () => h.call('Owner', 'POST', `/api/inventory/recipe-versions/${id}/decision`, { decision: 'APPROVE' });
    const withdraw = (id: string) => () => h.call('Manager', 'POST', `/api/inventory/recipe-versions/${id}/withdraw`, {});

    const first = await propose('0.21');
    const [approved, late] = await race(await recipeLock(await recipeOf(target)), approve(first), withdraw(first));
    expect(approved.statusCode).toBe(200);
    expect([late.statusCode, late.json().error]).toEqual([409, 'ALREADY_DECIDED']);
    expect(await statusOf(first)).toBe('ACTIVE');

    const second = await propose('0.22');
    const [withdrawn, lateApproval] = await race(await recipeLock(await recipeOf(target)), withdraw(second), approve(second));
    expect(withdrawn.statusCode).toBe(200);
    expect([lateApproval.statusCode, lateApproval.json().error]).toEqual([409, 'ALREADY_DECIDED']);
    expect(await statusOf(second)).toBe('WITHDRAWN');
    expect(await h.count(`SELECT count(*) AS n FROM menu_recipe_version WHERE recipe_id = $1 AND status = 'ACTIVE'`, [await recipeOf(target)])).toBe(1);
  });

  it('C12: a recipe line saved while its item gets another base unit, both orders -> never a line in force with a stale base unit', async () => {
    const newItem = async () => (await h.ok('Owner', 'POST', '/api/inventory/items',
      { item_name: uniq('Race oil'), primary_item_type: 'RAW_MATERIAL', base_uom: f.kg.name, brand: 'House' }, 201)).json().id as string;
    const uomId = async (itemId: string) => (await h.admin.query<{ u: string }>('SELECT base_uom_id AS u FROM item_master WHERE id = $1', [itemId])).rows[0]!.u;
    const lineUom = async (versionId: string) => (await h.admin.query<{ u: string }>('SELECT base_uom_id AS u FROM menu_recipe_line WHERE version_id = $1', [versionId])).rows[0]!.u;
    const itemLock = (itemId: string) => holdLock('SELECT 1 FROM item_master WHERE id = $1 FOR UPDATE', [itemId]);
    const changeUnit = (itemId: string) => () => h.call('Owner', 'PATCH', `/api/inventory/items/${itemId}`, { base_uom: f.pcs.name });

    // Save first: the line commits in force, then the unit change is refused.
    const a = await newItem();
    const kgId = await uomId(a);
    const [saved, refused] = await race(await itemLock(a),
      () => save('Owner', f.menu.pizza.medium, { base_version_id: null, lines: [line(a, '0.05')] }), changeUnit(a));
    expect([saved.statusCode, saved.json().outcome]).toEqual([200, 'ACTIVE']);
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'ITEM_IN_ACTIVE_RECIPE']);
    expect([await uomId(a), await lineUom(saved.json().version.id)]).toEqual([kgId, kgId]);

    // Unit change first: it commits, then the line is saved with the item's new base unit.
    const b = await newItem();
    const [changed, savedAfter] = await race(await itemLock(b), changeUnit(b),
      () => save('Owner', f.menu.sevenUp.size, { base_version_id: null, lines: [line(b, '2')] }));
    expect(changed.statusCode).toBe(200);
    expect([savedAfter.statusCode, savedAfter.json().outcome]).toEqual([200, 'ACTIVE']);
    const pcsId = await uomId(b);
    expect(pcsId).not.toBe(kgId);
    expect(await lineUom(savedAfter.json().version.id)).toBe(pcsId);
  });
});

describe('batch races (2.6 C5)', () => {
  it('C5: two reversals of one batch queued on the stock pair -> one REVERSAL, the other 409 BATCH_ALREADY_REVERSED; stock taken back once', async () => {
    const batch = (await h.ok('Upper', 'POST', '/api/inventory/productions', { mode: 'MANUAL', outputs: [{ item_id: f.sauce.id, quantity: '4' }],
      lines: [{ item_id: f.cheese.id, quantity: '1' }], finalize: true }, 201, key())).json();
    const balance = async () => Number((await h.admin.query(
      'SELECT COALESCE(sum(quantity_delta), 0) AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [f.sauce.id, f.upper.id])).rows[0].b);
    const before = await balance();
    const pair = await holdLock("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))", [f.sauce.id, f.upper.id]);
    const reverse = (who: string) => () => h.call(who, 'POST', `/api/inventory/productions/${batch.id}/reverse`, { reason: 'Double entry' }, key());
    const [first, second] = await race(pair, reverse('Upper'), reverse('Manager'));
    expect(first.statusCode).toBe(201);
    expect([second.statusCode, second.json().error]).toEqual([409, 'BATCH_ALREADY_REVERSED']);
    expect(await h.count('SELECT count(*) AS n FROM production_batch WHERE reversal_of = $1', [batch.id])).toBe(1);
    expect(await balance()).toBe(before - 4);
  });
});
