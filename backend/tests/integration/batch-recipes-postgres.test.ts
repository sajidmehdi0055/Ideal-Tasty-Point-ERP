import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 5.3, batch recipe (docs/engineering/mahir-5.3-batch-recipe-contract.md 6): the recipe of a WIP
 * item on the extended menu recipe tables, against a real PostgreSQL schema as the runtime role, through the real
 * routes. Migration Down / Up with RCP-1 and 5.1 data present, grants, the database rules (head, header, lines,
 * cycle at COMMIT, output unit freeze), versions and approval exactly as menu recipes, the cycle answers (direct,
 * nested ACTIVE / PENDING, concurrent), the cost preview (purchase and nested batch rates), POS-6 untouched.
 */
const h = createHarness('mahir53');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MIGRATION = '202612310020_inventory_batch_recipes';

const wip = async (name: string, base = f.kg) => (await h.ok('Owner', 'POST', '/api/inventory/items',
  { item_name: uniq(name), primary_item_type: 'WIP_SEMI_FINISHED', base_uom: base.name, brand: 'House' }, 201)).json() as { id: string; item_name: string };
const line = (item_id: string, quantity: string, waste_pct?: string) => ({ item_id, pack_variant_id: null, quantity, ...(waste_pct === undefined ? {} : { waste_pct }) });
const url = (item: string) => `/api/inventory/batch-recipes/${item}`;
const detail = async (item: string, who = 'Owner') => (await h.ok(who, 'GET', url(item))).json();
const put = (who: string, item: string, body: Json) => h.call(who, 'PUT', url(item), body, key());
/** Saves on top of the version in force (a change note when there is one). */
async function save(who: string, item: string, body: Json) {
  const current = (await detail(item)).active?.id ?? null;
  return put(who, item, { base_version_id: current, output_quantity: '1', ...(current ? { change_note: 'Batch change' } : {}), ...body });
}
async function saved(who: string, item: string, body: Json) {
  const response = await save(who, item, body);
  if (response.statusCode !== 200) throw new Error(`save: ${response.statusCode} ${response.body}`);
  return response.json();
}
/** Runs SQL as the schema owner in a transaction that is always rolled back; returns the error, if any. */
async function refused(statements: (client: Json) => Promise<unknown>): Promise<Error | null> {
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

let kheer: { id: string; item_name: string };

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  kheer = await wip('Kheer base');
  // RCP-1 and 5.1 data present before the Down / Up below: a menu recipe with a line limited to order types.
  const menu = await h.call('Owner', 'PUT', `/api/inventory/recipes/${f.menu.pizza.large}`,
    { base_version_id: null, lines: [{ ...line(f.dough.id, '1'), order_types: ['TAKEAWAY'] }, line(f.cheese.id, '0.15')] }, key());
  if (menu.statusCode !== 200) throw new Error(`menu recipe: ${menu.statusCode} ${menu.body}`);
}, 180_000);
afterAll(() => h.tearDown());

describe('migration (contract 2)', () => {
  it('is the latest; Down without batch recipes removes only 5.3 and keeps RCP-1 / 5.1 data; Up again; a re-run is a no-op', async () => {
    const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name;
    // Later slices (e.g. Mahir 4.1, 3.3) are rolled back first so the Down targets 5.3 itself.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
    const menuRows = async () => (await h.admin.query(
      `SELECT r.target_id, l.item_id, l.quantity_base::text AS q, l.order_types FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id
       JOIN menu_recipe_line l ON l.version_id = v.id ORDER BY r.target_id, l.line_no`)).rows;
    const before = await menuRows();
    expect(before.some((r: Json) => r.order_types !== null)).toBe(true);
    await runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await latest()).toBe('202612310010_deal_option_extra');
    const columns = async () => (await h.admin.query(
      `SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = $1
       AND column_name IN ('wip_item_id', 'output_quantity', 'output_uom_id', 'extra_cost', 'instructions', 'waste_pct', 'quantity_stock_base')
       AND table_name LIKE 'menu_recipe%' ORDER BY 1`, [h.schema])).rows.map((r: Json) => r.c);
    expect(await columns()).toEqual([]);
    expect((await h.admin.query(
      `SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = 'menu_recipe'::regclass AND conname = 'menu_recipe_target_kind_check'`)).rows[0].d)
      .toBe("CHECK ((target_kind = ANY (ARRAY['SIZE'::text, 'ADDON'::text])))");
    expect(await menuRows()).toEqual(before);
    // Upgrade from 202612310010 with the data present.
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await h.count('SELECT count(*) AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).toBe(1);
    expect(await columns()).toHaveLength(7);
    expect(await menuRows()).toEqual(before);
    expect(await h.count(`SELECT count(*) AS n FROM menu_recipe_line WHERE quantity_stock_base <> quantity_base OR waste_pct IS NOT NULL`)).toBe(0);
    expect(await h.count(`SELECT count(*) AS n FROM menu_recipe_version WHERE output_quantity IS NOT NULL OR extra_cost IS NOT NULL`)).toBe(0);
    const names = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY name')).rows.map((r: Json) => r.name);
    const applied = await names();
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await names()).toEqual(applied);
  }, 120_000);

  it('grants: the runtime inserts the three writable columns only; stamped / generated columns and header updates are not granted', async () => {
    const may = async (table: string, column: string, privilege: string) => (await h.admin.query(
      'SELECT has_column_privilege($1, $2, $3, $4) AS ok', [h.role, `${h.schema}.${table}`, column, privilege])).rows[0].ok;
    expect(await may('menu_recipe', 'wip_item_id', 'INSERT')).toBe(true);
    for (const column of ['output_quantity', 'extra_cost', 'instructions']) expect(await may('menu_recipe_version', column, 'INSERT')).toBe(true);
    expect(await may('menu_recipe_line', 'waste_pct', 'INSERT')).toBe(true);
    expect(await may('menu_recipe_version', 'output_uom_id', 'INSERT')).toBe(false);
    expect(await may('menu_recipe_line', 'quantity_stock_base', 'INSERT')).toBe(false);
    for (const column of ['output_quantity', 'output_uom_id', 'extra_cost', 'instructions']) {
      expect(await may('menu_recipe_version', column, 'UPDATE'), column).toBe(false);
    }
    expect(await may('menu_recipe_line', 'waste_pct', 'UPDATE')).toBe(false);
  });
});

describe('first version, header, lines (contract 1, 2)', () => {
  it('a Manager\'s first batch recipe takes effect at once: stock quantity with waste, unit stamped, extra cost 0, instructions with a line break', async () => {
    const response = await put('Manager', kheer.id, {
      base_version_id: null, output_quantity: '20', instructions: 'Doodh ubalein\r\nPhir chawal',
      lines: [line(f.cheese.id, '8', '2'), line(f.sauce.id, '0.5')],
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ outcome: 'ACTIVE', version: { version_no: 1, status: 'ACTIVE', needs_approval: false, uses_no_stock: false } });
    expect(body.version.batch).toEqual({ output_quantity: '20', output_uom: f.kg.name, extra_cost: '0.00', instructions: 'Doodh ubalein\nPhir chawal' });
    expect(body.version.lines.map((l: Json) => [l.item_id, l.quantity_base, l.waste_pct, l.quantity_stock_base, l.order_types]))
      .toEqual([[f.cheese.id, '8', '2', '8.16', null], [f.sauce.id, '0.5', '0', '0.5', null]]);
    expect(body.recipe).toMatchObject({ target: { kind: 'BATCH', id: kheer.id, item_id: null, item_name: kheer.item_name, name: f.kg.name, department_id: null } });
    const stored = (await h.admin.query(
      `SELECT r.target_id, r.target_kind, v.output_uom_id, v.extra_cost::text AS extra FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id
       WHERE r.wip_item_id = $1`, [kheer.id])).rows[0];
    expect(stored).toMatchObject({ target_id: null, target_kind: 'BATCH', extra: '0.00' });
    expect(stored.output_uom_id).toBe((await h.admin.query('SELECT base_uom_id FROM item_master WHERE id = $1', [kheer.id])).rows[0].base_uom_id);
    const audit = (await h.admin.query(`SELECT action, after_data FROM menu_recipe_audit WHERE version_id = $1`, [body.version.id])).rows[0];
    expect(audit.action).toBe('ACTIVATE');
    expect(audit.after_data.batch).toEqual({ output_quantity: '20', output_uom_id: stored.output_uom_id, extra_cost: '0.00', instructions: 'Doodh ubalein\nPhir chawal' });
    expect(audit.after_data.lines.map((l: Json) => l.waste_pct)).toEqual(['2', '0']);
  });

  it('404 for an unknown item or a menu size; 409 BATCH_ITEM_NOT_WIP for a raw material (read and save)', async () => {
    for (const id of [randomUUID(), f.menu.pizza.large]) {
      const response = await h.call('Owner', 'GET', url(id));
      expect([response.statusCode, response.json().error]).toEqual([404, 'RECIPE_TARGET_NOT_FOUND']);
    }
    const read = await h.call('Owner', 'GET', url(f.cheese.id));
    expect([read.statusCode, read.json().error]).toEqual([409, 'BATCH_ITEM_NOT_WIP']);
    const write = await put('Owner', f.cheese.id, { base_version_id: null, output_quantity: '1', lines: [line(f.oil.id, '1')] });
    expect([write.statusCode, write.json().error]).toEqual([409, 'BATCH_ITEM_NOT_WIP']);
    const versions = await h.call('Owner', 'GET', `${url(f.cheese.id)}/versions`);
    expect([versions.statusCode, versions.json().error]).toEqual([409, 'BATCH_ITEM_NOT_WIP']);
    // A batch body on the menu route is refused (strict body), and a menu body on the batch route.
    const menuBody = await put('Owner', kheer.id, { base_version_id: null, lines: [{ ...line(f.oil.id, '1'), order_types: null }] });
    expect([menuBody.statusCode, menuBody.json().error]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('the database: head of a non-WIP or other-branch item, menu version with a header, batch version without output or lines, menu line with waste, batch line with order types', async () => {
    const head = (await h.admin.query('SELECT id, branch_id FROM menu_recipe WHERE wip_item_id = $1', [kheer.id])).rows[0];
    const menuHead = (await h.admin.query('SELECT id FROM menu_recipe WHERE target_id = $1', [f.menu.pizza.large])).rows[0].id;
    expect((await refused(c => c.query(`INSERT INTO menu_recipe (id, branch_id, target_kind, wip_item_id) VALUES ($1, $2, 'BATCH', $3)`,
      [randomUUID(), head.branch_id, f.cheese.id])))?.message).toMatch(/^BATCH_ITEM_NOT_WIP/);
    expect((await refused(c => c.query(`INSERT INTO menu_recipe (id, branch_id, target_kind, wip_item_id) VALUES ($1, 'other-branch', 'BATCH', $2)`,
      [randomUUID(), f.dough.id])))?.message).toMatch(/same branch/);
    expect((await refused(c => c.query(`INSERT INTO menu_recipe (id, branch_id, target_kind, menu_addon_id, wip_item_id) VALUES ($1, $2, 'ADDON', $3, $4)`,
      [randomUUID(), head.branch_id, f.menu.cheese, f.dough.id])))?.message).toMatch(/menu_recipe_batch_target|check constraint/);
    const version = (recipe: string, extra: string, values: unknown[]) => (c: Json) => c.query(
      `INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval${extra})
       VALUES ($1, $2, $3, 'PENDING', (SELECT id FROM menu_recipe_version WHERE recipe_id = $3 AND status = 'ACTIVE'), $4, 'x note', $5, true
               ${values.map((_, i) => `, $${i + 6}`).join('')})`,
      [randomUUID(), head.branch_id, recipe, 1, h.users.Manager!.id, ...values]);
    expect((await refused(version(menuHead, ', output_quantity', ['5'])))?.message).toMatch(/Only a batch recipe has an output/);
    expect((await refused(version(head.id, '', [])))?.message).toMatch(/has an output quantity and at least one line/);
    expect((await refused(async c => {
      await c.query(`INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval, output_quantity)
        VALUES ($1, $2, $3, 'PENDING', (SELECT id FROM menu_recipe_version WHERE recipe_id = $3 AND status = 'ACTIVE'), 0, 'x note', $4, true, 5)`,
      [randomUUID(), head.branch_id, head.id, h.users.Manager!.id]);
    }))?.message).toMatch(/has an output quantity and at least one line/);
    const withLine = (recipe: string, header: boolean, lineExtra: string, lineValue: unknown) => async (c: Json) => {
      const id = randomUUID();
      await c.query(`INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval
          ${header ? ', output_quantity' : ''})
        VALUES ($1, $2, $3, 'PENDING', (SELECT id FROM menu_recipe_version WHERE recipe_id = $3 AND status = 'ACTIVE'), 1, 'x note', $4, true ${header ? ', 5' : ''})`,
      [id, head.branch_id, recipe, h.users.Manager!.id]);
      await c.query(`INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, quantity, ${lineExtra}) VALUES ($1, $2, $3, 1, $4, 1, $5)`,
        [randomUUID(), head.branch_id, id, f.oil.id, lineValue]);
    };
    expect((await refused(withLine(menuHead, false, 'waste_pct', '2')))?.message).toMatch(/Waste % is only for a batch recipe line/);
    expect((await refused(withLine(head.id, true, 'order_types', ['TAKEAWAY'])))?.message).toMatch(/^BATCH_LINE_ORDER_TYPES/);
    expect((await refused(withLine(head.id, true, 'waste_pct', '100')))?.message).toMatch(/menu_recipe_line_waste_pct/);
    expect((await refused(withLine(head.id, true, 'waste_pct', '0')))).toBeNull();
    // The header never changes, whoever writes.
    const active = (await detail(kheer.id)).active.id;
    expect((await refused(c => c.query('UPDATE menu_recipe_version SET extra_cost = 5 WHERE id = $1', [active])))?.message).toMatch(/never changes/);
    await expect(h.runtime.query('UPDATE menu_recipe_version SET instructions = NULL WHERE id = $1', [active])).rejects.toThrow(/permission denied/);
  });
});

describe('versions and approval exactly as menu recipes (contract 1.4)', () => {
  it('a header-only change by a Manager waits; listed with header_changed; the Owner rejects, then approves the next; unchanged is 409', async () => {
    const unchanged = await save('Manager', kheer.id, { output_quantity: '20.000', instructions: 'Doodh ubalein\nPhir chawal',
      lines: [line(f.sauce.id, '0.5', '0'), line(f.cheese.id, '8', '2.00')] });
    expect([unchanged.statusCode, unchanged.json().error]).toEqual([409, 'RECIPE_UNCHANGED']);
    const body = { output_quantity: '20', extra_cost: '100', instructions: 'Doodh ubalein\nPhir chawal', lines: [line(f.cheese.id, '8', '2'), line(f.sauce.id, '0.5')] };
    const proposed = await save('Manager', kheer.id, body);
    expect(proposed.statusCode).toBe(200);
    expect(proposed.json()).toMatchObject({ outcome: 'PENDING', version: { status: 'PENDING', needs_approval: true, batch: { extra_cost: '100.00' } } });
    const pending = proposed.json().version.id as string;
    const changes = (await h.ok('Owner', 'GET', '/api/inventory/recipe-changes?status=PENDING&limit=200')).json() as Json[];
    expect(changes.find(c => c.version_id === pending)).toMatchObject({
      target: { kind: 'BATCH', id: kheer.id }, lines_added: 0, lines_removed: 0, lines_changed: 0, header_changed: true,
    });
    const review = (await h.ok('Owner', 'GET', `/api/inventory/recipe-versions/${pending}`)).json();
    expect(review).toMatchObject({ target: { kind: 'BATCH' }, version: { batch: { extra_cost: '100.00' } }, base: { batch: { extra_cost: '0.00' } }, diff: [] });
    const facts = (await h.admin.query(`SELECT facts FROM outbox_event WHERE entity_id = $1 AND event_type = 'recipe.change_approval_needed'`, [pending])).rows[0].facts;
    expect(facts).toMatchObject({ target_kind: 'BATCH', item_name: kheer.item_name, size_name: 'Batch recipe' });
    expect((await h.call('Owner', 'POST', `/api/inventory/recipe-versions/${pending}/decision`, { decision: 'REJECT', note: 'no' })).statusCode).toBe(200);
    expect((await detail(kheer.id)).active.batch.extra_cost).toBe('0.00');
    // A waste-only change, approved after the rejection.
    const next = await save('Manager', kheer.id, { ...body, lines: [line(f.cheese.id, '8', '3'), line(f.sauce.id, '0.5')] });
    expect(next.statusCode).toBe(200);
    const nextId = next.json().version.id;
    const nextReview = (await h.ok('Owner', 'GET', `/api/inventory/recipe-versions/${nextId}`)).json();
    expect(nextReview.diff).toEqual([expect.objectContaining({ item_id: f.cheese.id, before_waste_pct: '2', after_waste_pct: '3' })]);
    const approved = await h.call('Owner', 'POST', `/api/inventory/recipe-versions/${nextId}/decision`, { decision: 'APPROVE' });
    expect(approved.statusCode).toBe(200);
    const now = await detail(kheer.id);
    expect(now.active).toMatchObject({ id: nextId, version_no: 3, batch: { extra_cost: '100.00' } });
    expect(now.active.lines[0]).toMatchObject({ waste_pct: '3', quantity_stock_base: '8.24' });
    const decided = (await h.ok('Owner', 'GET', '/api/inventory/recipe-changes?status=DECIDED&limit=200')).json() as Json[];
    expect(decided.find(c => c.version_id === nextId)).toMatchObject({ header_changed: true, lines_changed: 1, status: 'ACTIVE' });
    const versions = (await h.ok('Owner', 'GET', `${url(kheer.id)}/versions`)).json() as Json[];
    expect(versions.map(v => [v.version_no, v.status])).toEqual([[3, 'ACTIVE'], [2, 'REJECTED'], [1, 'REPLACED']]);
    // An Owner's change takes effect at once.
    const owner = await save('Owner', kheer.id, { ...body, extra_cost: '120', lines: [line(f.cheese.id, '8', '3'), line(f.sauce.id, '0.5')] });
    expect(owner.json()).toMatchObject({ outcome: 'ACTIVE', version: { version_no: 4, batch: { extra_cost: '120.00' } } });
  });
});

describe('no cycle (contract 1.3, 2.1)', () => {
  it('a line of the output item itself -> 409 RECIPE_CYCLE with the line', async () => {
    const self = await wip('Self');
    const response = await put('Owner', self.id, { base_version_id: null, output_quantity: '1', lines: [line(f.oil.id, '1'), line(self.id, '1')] });
    expect([response.statusCode, response.json().error, response.json().line]).toEqual([409, 'RECIPE_CYCLE', 1]);
  });

  it('A ⊃ B in force, then B ⊃ A -> RECIPE_CYCLE; through a PENDING change too; a rejected or withdrawn change no longer counts', async () => {
    const [a, b, c] = [await wip('Cycle A'), await wip('Cycle B'), await wip('Cycle C')];
    await saved('Owner', a.id, { lines: [line(b.id, '1')] });
    const ab = await save('Owner', b.id, { lines: [line(f.oil.id, '1'), line(a.id, '1')] });
    expect([ab.statusCode, ab.json().error, ab.json().line]).toEqual([409, 'RECIPE_CYCLE', 1]);
    // Through a chain: C ⊃ A ⊃ B, B ⊃ C closes it.
    await saved('Owner', c.id, { lines: [line(a.id, '1')] });
    expect((await save('Owner', b.id, { lines: [line(c.id, '1')] })).json().error).toBe('RECIPE_CYCLE');
    // PENDING: the Manager proposes B (first version, his own: direct) and then B ⊃ oil + X; a pending change of X ⊃ B
    // makes B ⊃ X a cycle.
    const x = await wip('Cycle X');
    await saved('Manager', x.id, { lines: [line(f.oil.id, '1')] });
    await saved('Manager', b.id, { lines: [line(f.oil.id, '1')] });
    const pendingX = await saved('Manager', x.id, { lines: [line(f.oil.id, '1'), line(b.id, '1')] });
    expect(pendingX.outcome).toBe('PENDING');
    expect((await save('Owner', b.id, { lines: [line(f.oil.id, '1'), line(x.id, '1')] })).json().error).toBe('RECIPE_CYCLE');
    expect((await h.call('Manager', 'POST', `/api/inventory/recipe-versions/${pendingX.version.id}/withdraw`, {})).statusCode).toBe(200);
    // Withdrawn: no longer an edge. Then a rejected change is not one either.
    const bx = await save('Owner', b.id, { lines: [line(f.oil.id, '1'), line(x.id, '1')] });
    expect(bx.statusCode).toBe(200);
    // Rejected: Z ⊃ Y proposed and rejected; then Y ⊃ Z is allowed.
    const [y, z] = [await wip('Cycle Y'), await wip('Cycle Z')];
    await saved('Manager', y.id, { lines: [line(f.oil.id, '1')] });
    await saved('Manager', z.id, { lines: [line(f.oil.id, '1')] });
    const pendingZ = await saved('Manager', z.id, { lines: [line(f.oil.id, '1'), line(y.id, '1')] });
    expect((await save('Owner', y.id, { lines: [line(f.oil.id, '1'), line(z.id, '1')] })).json().error).toBe('RECIPE_CYCLE');
    expect((await h.call('Owner', 'POST', `/api/inventory/recipe-versions/${pendingZ.version.id}/decision`, { decision: 'REJECT', note: 'no' })).statusCode).toBe(200);
    expect((await save('Owner', y.id, { lines: [line(f.oil.id, '1'), line(z.id, '1')] })).statusCode).toBe(200);
  });

  it('two concurrent saves that would close a cycle: one commits, the other 409 RECIPE_CYCLE', async () => {
    const [p, q] = [await wip('Race P'), await wip('Race Q')];
    const results = await Promise.all([
      put('Owner', p.id, { base_version_id: null, output_quantity: '1', lines: [line(q.id, '1')] }),
      put('Owner', q.id, { base_version_id: null, output_quantity: '1', lines: [line(p.id, '1')] }),
    ]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(results.find(r => r.statusCode === 409)!.json().error).toBe('RECIPE_CYCLE');
  });

  it('graph lock, interleaved by hand: the second writer of a closing edge waits for the first to commit, then is refused', async () => {
    const [p, q] = [await wip('Lock P'), await wip('Lock Q')];
    const branch = (await h.admin.query('SELECT branch_id FROM item_master WHERE id = $1', [p.id])).rows[0].branch_id;
    /** Head, first version (Owner: direct, ACTIVE) and one line `output ⊃ item`, as raw SQL in the client's open transaction. */
    const write = async (client: Json, output: string, item: string) => {
      const head = randomUUID();
      const version = randomUUID();
      await client.query(`INSERT INTO menu_recipe (id, branch_id, target_kind, wip_item_id) VALUES ($1, $2, 'BATCH', $3)`, [head, branch, output]);
      await client.query(`INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, line_count, proposed_by, needs_approval, output_quantity)
        VALUES ($1, $2, $3, 'ACTIVE', 1, $4, false, 1)`, [version, branch, head, h.users.Owner!.id]);
      await client.query(`INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, quantity) VALUES ($1, $2, $3, 1, $4, 1)`,
        [randomUUID(), branch, version, item]);
    };
    const [first, second] = [await h.admin.connect(), await h.admin.connect()];
    try {
      await first.query('BEGIN');
      await write(first, p.id, q.id); // P ⊃ Q, not committed: holds the branch's graph lock.
      await second.query('BEGIN');
      const secondPid = (await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const secondRun = (async () => {
        await write(second, q.id, p.id); // Q ⊃ P would close the cycle.
        await second.query('COMMIT');
      })().then(() => null, (error: Error) => error);
      // The second writer must be waiting on the advisory graph lock while the first is open.
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i += 1) {
        waiting = (await h.admin.query(
          `SELECT count(*)::int AS n FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted`, [secondPid])).rows[0].n > 0;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 50));
      }
      expect(waiting).toBe(true);
      await first.query('COMMIT');
      const error = await secondRun;
      expect(error?.message).toMatch(/^RECIPE_CYCLE/);
    } finally {
      await second.query('ROLLBACK').catch(() => undefined);
      await first.query('ROLLBACK').catch(() => undefined);
      first.release();
      second.release();
    }
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe WHERE wip_item_id = $1', [p.id])).toBe(1);
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe WHERE wip_item_id = $1', [q.id])).toBe(0);
  });

  it('the database refuses a cycle at COMMIT whoever writes (no service pre-check)', async () => {
    const [e, g] = [await wip('Db E'), await wip('Db G')];
    await saved('Owner', g.id, { lines: [line(e.id, '1')] });
    const branch = (await h.admin.query('SELECT branch_id FROM item_master WHERE id = $1', [e.id])).rows[0].branch_id;
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      const head = randomUUID();
      const version = randomUUID();
      await client.query(`INSERT INTO menu_recipe (id, branch_id, target_kind, wip_item_id) VALUES ($1, $2, 'BATCH', $3)`, [head, branch, e.id]);
      await client.query(`INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, line_count, proposed_by, needs_approval, output_quantity)
        VALUES ($1, $2, $3, 'ACTIVE', 1, $4, false, 1)`, [version, branch, head, h.users.Owner!.id]);
      await client.query(`INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, quantity) VALUES ($1, $2, $3, 1, $4, 1)`,
        [randomUUID(), branch, version, g.id]);
      await expect(client.query('COMMIT')).rejects.toThrow(/^RECIPE_CYCLE/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe WHERE wip_item_id = $1', [e.id])).toBe(0);
  });
});

describe('the output item (contract 2.1 step 5, decision 7)', () => {
  it('its base unit is frozen while its batch recipe is in force; switching it off is allowed, then a save answers 409 ITEM_INACTIVE', async () => {
    const out = await wip('Output only');
    await saved('Owner', out.id, { lines: [line(f.oil.id, '1')] });
    const other = (await h.admin.query('SELECT id FROM uom_master WHERE id <> (SELECT base_uom_id FROM item_master WHERE id = $1) LIMIT 1', [out.id])).rows[0].id;
    await expect(h.admin.query('UPDATE item_master SET base_uom_id = $2 WHERE id = $1', [out.id, other])).rejects.toThrow(/^ITEM_IN_ACTIVE_RECIPE: this item is the output of a batch recipe/);
    await h.admin.query('UPDATE item_master SET active = false WHERE id = $1', [out.id]);
    const response = await save('Owner', out.id, { lines: [line(f.oil.id, '2')] });
    expect([response.statusCode, response.json().error]).toEqual([409, 'ITEM_INACTIVE']);
    // The list's active filter is the item's.
    const inactive = (await h.ok('Owner', 'GET', '/api/inventory/recipes?kind=BATCH&active=false&limit=200')).json() as Json[];
    expect(inactive.map(r => r.target.id)).toContain(out.id);
    await h.admin.query('UPDATE item_master SET active = true WHERE id = $1', [out.id]);
  });
});

describe('list and summary (contract 3)', () => {
  it('kind=BATCH lists the branch\'s WIP items with state and output; search by name; department_id -> 400; summary.batches', async () => {
    const rows = (await h.ok('Owner', 'GET', '/api/inventory/recipes?kind=BATCH&limit=200')).json() as Json[];
    expect(rows.every(r => r.target.kind === 'BATCH')).toBe(true);
    expect(rows.map(r => r.target.id)).toEqual(expect.arrayContaining([kheer.id, f.dough.id, f.sauce.id]));
    expect(rows.map(r => r.target.id)).not.toContain(f.cheese.id);
    expect(rows.find(r => r.target.id === kheer.id)).toMatchObject({ active_version: { version_no: 4, output_quantity: '20' }, target: { name: f.kg.name } });
    const missing = (await h.ok('Owner', 'GET', '/api/inventory/recipes?kind=BATCH&state=MISSING&limit=200')).json() as Json[];
    expect(missing.map(r => r.target.id)).toContain(f.dough.id);
    expect(missing.map(r => r.target.id)).not.toContain(kheer.id);
    const search = (await h.ok('Owner', 'GET', `/api/inventory/recipes?kind=BATCH&search=${encodeURIComponent(kheer.item_name)}`)).json() as Json[];
    expect(search.map(r => r.target.id)).toEqual([kheer.id]);
    const first = await h.ok('Owner', 'GET', '/api/inventory/recipes?kind=BATCH&limit=1');
    const cursor = first.headers['x-next-cursor'] as string;
    expect(cursor).toBeTruthy();
    const second = (await h.ok('Owner', 'GET', `/api/inventory/recipes?kind=BATCH&limit=1&cursor=${encodeURIComponent(cursor)}`)).json() as Json[];
    expect(second[0]!.target.id).toBe(rows[1]!.target.id);
    const dept = await h.call('Owner', 'GET', `/api/inventory/recipes?kind=BATCH&department_id=${f.menu.pizzaDept}`);
    expect([dept.statusCode, dept.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const summary = (await h.ok('Owner', 'GET', '/api/inventory/recipes/summary')).json();
    const wipCount = await h.count(`SELECT count(*) AS n FROM item_master WHERE primary_item_type = 'WIP_SEMI_FINISHED' AND active`);
    expect(summary.batches).toMatchObject({ total_active: wipCount });
    expect(summary.batches.with_recipe).toBeGreaterThanOrEqual(5);
    // The menu lists are unchanged.
    const sizes = (await h.ok('Owner', 'GET', '/api/inventory/recipes?limit=200')).json() as Json[];
    expect(sizes.every(r => r.target.kind === 'SIZE')).toBe(true);
    expect(sizes.find(r => r.target.id === f.menu.pizza.large)!.active_version.output_quantity).toBeNull();
  });
});

describe('cost preview (contract 1.5)', () => {
  it('average line with waste, nested WIP without and with its own recipe, also in a menu recipe; without purchase.view no cost fields', async () => {
    // Cheese: the Up of 4.1 above started its average from its last purchase, 1 450 / kg; 8 kg at 3 % = 8.24 kg -> 11 948.00.
    let version = (await detail(kheer.id)).active;
    expect(version.lines[0].cost).toEqual({ rate: '1450.000000', rate_per_base: '1450.00', line_cost: '11948.00', rate_source: 'AVERAGE' });
    expect(version.lines[1].cost).toEqual({ rate: null, rate_per_base: null, line_cost: null, rate_source: null });
    expect(version.cost_total).toEqual({ known: '11948.00', lines_without_price: 1 });
    expect(version.batch_cost).toEqual({ total: null, unit_cost: null });
    // The sauce gets its own batch recipe: 10 kg from 1 kg cheese + Rs 50 -> (1 450 + 50) ÷ 10 = 150 / kg.
    await saved('Owner', f.sauce.id, { output_quantity: '10', extra_cost: '50', lines: [line(f.cheese.id, '1')] });
    version = (await detail(kheer.id)).active;
    expect(version.lines[1].cost).toEqual({ rate: '150.000000', rate_per_base: '150.00', line_cost: '75.00', rate_source: 'BATCH_RECIPE' });
    // Total = 11 948 + 75 + 120 extra = 12 143; unit = 12 143 ÷ 20 = 607.15.
    expect(version.batch_cost).toEqual({ total: '12143.00', unit_cost: '607.15' });
    // A menu recipe's WIP line without a batch recipe and without an own price has no rate; with a batch recipe it costs that (PKQ-313).
    const menuLarge = async () => (await h.ok('Owner', 'GET', `/api/inventory/recipes/${f.menu.pizza.large}`)).json().active;
    let menu = await menuLarge();
    expect(menu.lines.find((l: Json) => l.item_id === f.dough.id).cost).toEqual({ rate: null, rate_per_base: null, line_cost: null, rate_source: null });
    expect(menu.lines.find((l: Json) => l.item_id === f.cheese.id).cost).toMatchObject({ line_cost: '217.50', rate_source: 'AVERAGE' });
    await saved('Owner', f.dough.id, { output_quantity: '3', extra_cost: '10', lines: [line(f.sauce.id, '1')] }); // (150 + 10) ÷ 3
    menu = await menuLarge();
    expect(menu.lines.find((l: Json) => l.item_id === f.dough.id).cost)
      .toEqual({ rate: '53.333333', rate_per_base: '53.33', line_cost: '53.33', rate_source: 'BATCH_RECIPE' });
    expect(menu.batch).toBeNull();
    // Without purchase.view (the Head: recipe.view, recipe.manage): no cost fields; the extra cost is recipe content.
    const head = (await detail(kheer.id, 'Head')).active;
    expect(head.lines.every((l: Json) => l.cost === undefined)).toBe(true);
    expect(head.cost_total).toBeUndefined();
    expect(head.batch_cost).toBeUndefined();
    expect(head.batch.extra_cost).toBe('120.00');
  });
});

describe('POS-6 never reads a batch head (contract 1.6)', () => {
  it('batch heads have no target_id; a sale of a size without recipe is still NO_RECIPE', async () => {
    expect(await h.count(`SELECT count(*) AS n FROM menu_recipe WHERE target_kind = 'BATCH' AND target_id IS NOT NULL`)).toBe(0);
    expect(await h.count(`SELECT count(*) AS n FROM menu_recipe WHERE target_kind = 'BATCH'`)).toBeGreaterThan(0);
    await h.addUser('Cashier', 'CASHIER');
    await h.addUser('PizzaScreen', 'STATION', { department: f.menu.pizzaDept });
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.pizzaDept}`, { stock_location_id: f.pizzaLoc.id }, 200);
    const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Cat53') })).json().id;
    const size = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('No recipe'), category_id: category,
      department_id: f.menu.pizzaDept, sizes: [{ name: 'Regular', price: '500' }] })).json().sizes[0].id;
    await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201);
    await h.ok('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: f.menu.counter, opening_float: '0' }, 201);
    const order = await h.call('Cashier', 'POST', '/api/pos/orders', { pos_counter_id: f.menu.counter, order_type: 'TAKEAWAY', menu_version: '1',
      expected_total: '500.00', lines: [{ kind: 'ITEM', size_id: size, quantity: 1, expected_line_total: '500.00' }] }, { 'idempotency-key': `k-${randomUUID()}` });
    expect(order.statusCode).toBe(201);
    const o = order.json();
    const ticket = o.tickets.find((t: Json) => t.department_id === f.menu.pizzaDept).id;
    expect((await h.call('PizzaScreen', 'POST', `/api/kds/tickets/${ticket}/ready`, {})).statusCode).toBe(200);
    const consumption = (await h.admin.query('SELECT kind FROM sale_consumption WHERE order_line_id = $1', [o.lines[0].id])).rows;
    expect(consumption).toEqual([{ kind: 'NO_RECIPE' }]);
  });
});

describe('migration Down with batch recipes (contract 2.2)', () => {
  it('refuses and changes nothing', async () => {
    const heads = await h.count(`SELECT count(*) AS n FROM menu_recipe WHERE target_kind = 'BATCH'`);
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 5\.3 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM menu_recipe WHERE target_kind = 'BATCH'`)).toBe(heads);
    expect((await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name).toBe(MIGRATION);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
  }, 120_000);
});
