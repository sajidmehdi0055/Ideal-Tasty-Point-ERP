import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, sleep } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * RCP-1 recipes through the API on real PostgreSQL (docs/engineering/rcp-1-prd-0-contract.md
 * 13.2 items 1 – 11, 16, 18 – 21, 23): the runtime role with the shipped
 * grants, the real login, the real migration.
 */
const h = createHarness('rcp1api');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
}, 120_000);
afterAll(() => h.tearDown());

const cp = (...codes: number[]) => String.fromCodePoint(...codes);
const line = (item_id: string, quantity: string, pack_variant_id: string | null = null) => ({ item_id, pack_variant_id, quantity });
const save = (who: string, target: string, body: Record<string, unknown>, headers = key()) => h.call(who, 'PUT', `/api/inventory/recipes/${target}`, body, headers);
const audits = async (versionId: string) => (await h.admin.query(
  'SELECT action, actor_id, actor_role, session_id FROM menu_recipe_audit WHERE version_id = $1 ORDER BY occurred_at', [versionId])).rows;
const notifications = async (versionId: string) => (await h.admin.query(
  `SELECT recipient_user_id, title, body, payload, actions, resolved_at, resolution FROM notification
   WHERE entity_type = 'RECIPE_CHANGE' AND entity_id = $1 ORDER BY recipient_user_id`, [versionId])).rows;

describe('recipes: first version, changes, approval (13.2 items 1 – 5)', () => {
  let v1: string;
  let v2: string;

  it('1. a Manager\'s first recipe of Large takes effect at once; no longer missing; audit ACTIVATE with the stamped role and the session', async () => {
    const missingBefore = (await h.ok('Manager', 'GET', '/api/inventory/recipes?state=MISSING&limit=200')).json() as { target: { id: string } }[];
    expect(missingBefore.map(r => r.target.id)).toContain(f.menu.pizza.large);
    const response = await save('Manager', f.menu.pizza.large, { base_version_id: null, lines: [line(f.dough.id, '1'), line(f.cheese.id, '0.15')] });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.outcome).toBe('ACTIVE');
    expect(body.version).toMatchObject({
      version_no: 1, status: 'ACTIVE', base_version_id: null, needs_approval: false, decided_by: null, uses_no_stock: false,
      proposed_by: { id: h.users.Manager!.id, role: 'MANAGER' },
    });
    expect(body.version.lines.map((l: { quantity_base: string; base_uom: string }) => [l.quantity_base, l.base_uom]))
      .toEqual([['1', f.pcs.name], ['0.15', f.kg.name]]);
    expect(body.recipe).toMatchObject({ active: { id: body.version.id }, waiting: null, save_mode: 'NEEDS_APPROVAL', can_decide: false });
    v1 = body.version.id;
    const missingAfter = (await h.ok('Manager', 'GET', '/api/inventory/recipes?state=MISSING&limit=200')).json() as { target: { id: string } }[];
    expect(missingAfter.map(r => r.target.id)).not.toContain(f.menu.pizza.large);
    const rows = await audits(v1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'ACTIVATE', actor_id: h.users.Manager!.id, actor_role: 'MANAGER' });
    expect(rows[0].session_id).not.toBeNull();
    expect(rows[0].session_id).toBe((await h.admin.query(`SELECT id FROM user_session WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [h.users.Manager!.id])).rows[0].id);
  });

  it('2. the Manager\'s change waits; v1 stays in force; only the Owners are notified (no quantity in title / body); the Owner approves from the notification', async () => {
    const response = await save('Manager', f.menu.pizza.large,
      { base_version_id: v1, lines: [line(f.dough.id, '1'), line(f.cheese.id, '0.18')], change_note: 'More cheese per owner taste' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ outcome: 'PENDING', version: { version_no: 2, status: 'PENDING', needs_approval: true, base_version_id: v1 } });
    v2 = response.json().version.id;
    expect(response.json().recipe).toMatchObject({ active: { id: v1 }, waiting: { id: v2 }, save_mode: null, can_withdraw: true, can_decide: false });
    await f.drainOutbox();
    const rows = await notifications(v2);
    expect(rows.map(r => r.recipient_user_id).sort()).toEqual([h.users.Owner!.id, h.users.Owner2!.id].sort());
    expect(rows[0]).toMatchObject({ actions: ['APPROVE', 'REJECT'], payload: { change_note: 'More cheese per owner taste', lines_changed: 1, version_no: 2 } });
    expect(rows[0].title).toMatch(/^Recipe change: .* · Large$/);
    expect(rows[0].body).toBe('v2 by Manager Person (Manager) · 1 changed');
    expect(`${rows[0].title} ${rows[0].body}`).not.toMatch(/0\.18|cheese|kg/i);
    const ownerDetail = (await h.ok('Owner', 'GET', `/api/inventory/recipes/${f.menu.pizza.large}`)).json();
    expect(ownerDetail).toMatchObject({ can_decide: true, can_withdraw: false, save_mode: null });
    const mine = rows.find(r => r.recipient_user_id === h.users.Owner!.id)!;
    const notificationId = (await h.admin.query('SELECT id FROM notification WHERE entity_id = $1 AND recipient_user_id = $2', [v2, h.users.Owner!.id])).rows[0].id;
    expect(mine).toBeTruthy();
    const decided = await h.call('Owner', 'POST', `/api/inventory/recipe-versions/${v2}/decision`, { decision: 'APPROVE', note: 'ok' },
      { 'x-notification-id': notificationId, 'x-notification-channel': 'LIVE' });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().version).toMatchObject({ status: 'ACTIVE', decided_by: { id: h.users.Owner!.id, role: 'OWNER' }, decision_note: 'ok' });
    const times = (await h.admin.query('SELECT id, status, effective_from, effective_to FROM menu_recipe_version WHERE id = ANY($1::uuid[])', [[v1, v2]])).rows;
    const old = times.find(t => t.id === v1)!;
    const now = times.find(t => t.id === v2)!;
    expect([old.status, now.status]).toEqual(['REPLACED', 'ACTIVE']);
    expect(old.effective_to.getTime()).toBe(now.effective_from.getTime());
    await sleep(100);
    expect((await h.admin.query('SELECT outcome, channel, entity_type FROM notification_action WHERE entity_id = $1', [v2])).rows)
      .toEqual([{ outcome: 'APPLIED', channel: 'LIVE', entity_type: 'RECIPE_CHANGE' }]);
    await f.drainOutbox();
    const resolved = await notifications(v2);
    expect(resolved.every(r => r.resolved_at !== null && r.resolution.outcome === 'APPROVED' && r.resolution.by_name === 'Owner Person')).toBe(true);
    expect(JSON.stringify(resolved.map(r => r.resolution))).not.toMatch(/cheese/i);
    expect((await audits(v2)).map(a => [a.action, a.actor_role])).toEqual([['PROPOSE', 'MANAGER'], ['APPROVE', 'OWNER']]);
    // Again (the other Owner, from his notification) -> ALREADY_DECIDED, recorded ALREADY_DONE.
    const again = await h.call('Owner2', 'POST', `/api/inventory/recipe-versions/${v2}/decision`, { decision: 'REJECT' });
    expect([again.statusCode, again.json().error, again.json().version.status]).toEqual([409, 'ALREADY_DECIDED', 'ACTIVE']);
  });

  it('3. a Kitchen head\'s FIRST version waits too; a forged role label is ignored (the database stamps it from app_user)', async () => {
    const response = await save('Head', f.menu.pizza.medium, { base_version_id: null, lines: [line(f.dough.id, '1')] });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ outcome: 'PENDING', version: { proposed_by: { role: 'KITCHEN' }, base_version_id: null } });
    const waiting = response.json().version.id;
    // A context that claims OWNER for the Head: the user row decides (8.1, M-1).
    const { PgRecipeRepository } = await import('../../src/inventory/persistence/pg-recipe-repository.js');
    const repo = new PgRecipeRepository(h.runtime);
    const forged = { ...(await h.contextOf(h.users.Head!.id)), role: 'OWNER' };
    await expect(repo.save({ kind: 'MENU', id: f.menu.pizza.medium }, { base_version_id: null, lines: [{ ...line(f.oil.id, '0.01'), order_types: null }] }, { key: 'forged-1', hash: 'a'.repeat(64) },
      forged, { withCost: false, canManage: true, canApprove: true })).rejects.toMatchObject({ code: 'RECIPE_CHANGE_PENDING' });
    // The Head withdraws; resolved WITHDRAWN.
    const withdrawn = await h.call('Head', 'POST', `/api/inventory/recipe-versions/${waiting}/withdraw`, {});
    expect(withdrawn.statusCode).toBe(200);
    expect(withdrawn.json().version).toMatchObject({ status: 'WITHDRAWN', decided_by: { id: h.users.Head!.id, role: 'KITCHEN' } });
    await f.drainOutbox();
    expect((await notifications(waiting)).every(r => r.resolution?.outcome === 'WITHDRAWN')).toBe(true);
    // With the forged OWNER label and nothing waiting, the version still waits: proposed_role is KITCHEN.
    const second = await repo.save({ kind: 'MENU', id: f.menu.pizza.medium }, { base_version_id: null, lines: [{ ...line(f.oil.id, '0.01'), order_types: null }] }, { key: 'forged-2', hash: 'b'.repeat(64) },
      forged, { withCost: false, canManage: true, canApprove: true });
    expect(second.result).toMatchObject({ outcome: 'PENDING', version: { proposed_by: { role: 'KITCHEN' } } });
    // The Owner rejects it (clean-up for the next cases).
    expect((await h.call('Owner', 'POST', `/api/inventory/recipe-versions/${second.result.version.id}/decision`, { decision: 'REJECT', note: 'no' })).statusCode).toBe(200);
  });

  it('4. while a change waits nobody saves; a Manager cannot decide (403); the proposer withdraws; an Owner rejects; the version in force stays', async () => {
    const pending = (await save('Manager', f.menu.pizza.large,
      { base_version_id: v2, lines: [line(f.dough.id, '1'), line(f.cheese.id, '0.2')], change_note: 'Even more cheese' })).json().version.id;
    const blocked = await save('Owner', f.menu.pizza.large, { base_version_id: v2, lines: [line(f.dough.id, '2')], change_note: 'Direct change' });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ error: 'RECIPE_CHANGE_PENDING', waiting: { id: pending, proposed_by_name: 'Manager Person' } });
    const manager = await h.call('Manager', 'POST', `/api/inventory/recipe-versions/${pending}/decision`, { decision: 'APPROVE' });
    expect([manager.statusCode, manager.json().error]).toEqual([403, 'FORBIDDEN']);
    const notMine = await h.call('Head', 'POST', `/api/inventory/recipe-versions/${pending}/withdraw`, {});
    expect([notMine.statusCode, notMine.json().error]).toEqual([403, 'NOT_YOUR_CHANGE']);
    const rejected = await h.call('Owner2', 'POST', `/api/inventory/recipe-versions/${pending}/decision`, { decision: 'REJECT', note: 'Too much' });
    expect(rejected.json().version).toMatchObject({ status: 'REJECTED', decision_note: 'Too much', decided_by: { role: 'OWNER' } });
    expect(rejected.json().in_force.id).toBe(v2);
    const withdrawLate = await h.call('Manager', 'POST', `/api/inventory/recipe-versions/${pending}/withdraw`, {});
    expect([withdrawLate.statusCode, withdrawLate.json().error]).toEqual([409, 'ALREADY_DECIDED']);
    // An inactive Owner cannot decide (the session is refused at login level, the database refuses ACTOR_INVALID).
    const next = (await save('Manager', f.menu.pizza.large,
      { base_version_id: v2, lines: [line(f.dough.id, '1'), line(f.cheese.id, '0.21')], change_note: 'Try again' })).json().version.id;
    await h.addUser('OwnerOff', 'OWNER');
    await h.admin.query('UPDATE app_user SET active = false WHERE id = $1', [h.users.OwnerOff!.id]);
    expect((await h.call('OwnerOff', 'POST', `/api/inventory/recipe-versions/${next}/decision`, { decision: 'APPROVE' })).statusCode).toBeGreaterThanOrEqual(401);
    expect((await h.call('Manager', 'POST', `/api/inventory/recipe-versions/${next}/withdraw`, {})).statusCode).toBe(200);
  });

  it('5. a stale editor (base v1 while v2 is in force) -> 409 RECIPE_CHANGED with the current detail', async () => {
    const stale = await save('Owner', f.menu.pizza.large, { base_version_id: v1, lines: [line(f.dough.id, '3')], change_note: 'Stale editor' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'RECIPE_CHANGED', current: { active: { id: v2 }, target: { id: f.menu.pizza.large } } });
    const missingBase = await save('Owner', f.menu.pizza.large, { base_version_id: null, lines: [line(f.dough.id, '3')] });
    expect(missingBase.json().error).toBe('RECIPE_CHANGED');
  });
});

describe('recipes: refusals, idempotency, cost, lists, history (13.2 items 6 – 10, 20)', () => {
  it('6. refusals', async () => {
    const size = f.menu.mango.size;
    const expectError = async (body: Record<string, unknown>, status: number, error: string, who = 'Owner', target = size) => {
      const response = await save(who, target, body);
      expect({ status: response.statusCode, error: response.json().error }).toEqual({ status, error });
      return response.json();
    };
    await expectError({ base_version_id: null, lines: [line(f.oil.id, '1')] }, 404, 'RECIPE_TARGET_NOT_FOUND', 'Owner', f.menu.deal.size);
    for (const quantity of ['0', '-1', '0.1234567', '100001', 'abc']) await expectError({ base_version_id: null, lines: [line(f.oil.id, quantity)] }, 400, 'VALIDATION_ERROR');
    expect((await expectError({ base_version_id: null, lines: [line(f.oil.id, '1'), line(f.retired.id, '1')] }, 409, 'RECIPE_ITEM_INACTIVE')).line).toBe(1);
    expect((await expectError({ base_version_id: null, lines: [line(f.oil.id, '1', f.cheeseBlock)] }, 409, 'RECIPE_PACK_INVALID')).line).toBe(0);
    expect((await expectError({ base_version_id: null, lines: [line(f.oil.id, '1'), line(f.oil.id, '2')] }, 400, 'DUPLICATE_RECIPE_ITEM')).lines).toEqual([0, 1]);
    await expectError({ base_version_id: null, lines: Array.from({ length: 41 }, () => line(f.oil.id, '1')) }, 400, 'VALIDATION_ERROR');
    await expectError({ base_version_id: null, lines: [] }, 400, 'VALIDATION_ERROR');
    await expectError({ base_version_id: null, lines: [line('00000000-0000-4000-8000-000000000001', '1')] }, 404, 'ITEM_NOT_FOUND');
    await expectError({ base_version_id: null, lines: [line(f.oil.id, '1')], extra: true }, 400, 'VALIDATION_ERROR');
    expect((await h.call('Keeper', 'PUT', `/api/inventory/recipes/${size}`, { base_version_id: null, lines: [] }, key())).statusCode).toBe(403);
    expect((await h.call('Owner', 'PUT', `/api/inventory/recipes/${size}`, { base_version_id: null, lines: [line(f.oil.id, '1')] })).json().error)
      .toBe('IDEMPOTENCY_KEY_REQUIRED');
    // "Uses no stock": zero lines with the tick.
    const none = await save('Owner', size, { base_version_id: null, lines: [], uses_no_stock: true });
    expect(none.json()).toMatchObject({ outcome: 'ACTIVE', version: { uses_no_stock: true, lines: [] } });
    const v = none.json().version.id;
    await expectError({ base_version_id: v, lines: [line(f.oil.id, '1')] }, 400, 'CHANGE_NOTE_REQUIRED');
    await expectError({ base_version_id: v, lines: [], uses_no_stock: true, change_note: 'Same again' }, 409, 'RECIPE_UNCHANGED');
    // Another branch's size: 404.
    await h.addUser('OtherOwner', 'OWNER', { branch: 'branch-other' });
    await expectError({ base_version_id: null, lines: [line(f.oil.id, '1')] }, 404, 'RECIPE_TARGET_NOT_FOUND', 'OtherOwner');
    expect((await h.call('OtherOwner', 'GET', `/api/inventory/recipes/${size}`)).statusCode).toBe(404);
  });

  it('20. the change note follows the POS text rules (400 naming the field); Urdu with RLM / ZWNJ is saved', async () => {
    const size = f.menu.mango.size;
    const base = (await h.ok('Owner', 'GET', `/api/inventory/recipes/${size}`)).json().active.id;
    for (const bad of [cp(0x202e), cp(0x2028), cp(0x2800), cp(0x07)]) {
      const response = await save('Owner', size, { base_version_id: base, lines: [line(f.oil.id, '0.5')], change_note: `Note ${bad} here` });
      expect(response.statusCode).toBe(400);
      expect(JSON.stringify(response.json().issues)).toMatch(/Reason for the change/);
    }
    const urdu = `${cp(0x200f)}زیادہ${cp(0x200c)} تیل`;
    const ok = await save('Owner', size, { base_version_id: base, lines: [line(f.oil.id, '0.5')], change_note: urdu });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().version.change_note).toBe(urdu);
  });

  it('7. the same PUT with the same key: one version, the replay shows the current state; same key, other body -> 409', async () => {
    const size = f.menu.sevenUp.size;
    const headers = key();
    const body = { base_version_id: null, lines: [line(f.oil.id, '0.02')] };
    const first = await save('Owner', size, body, headers);
    const again = await save('Owner', size, body, headers);
    expect(first.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json().version.id).toBe(first.json().version.id);
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe_version v JOIN menu_recipe r ON r.id = v.recipe_id WHERE r.target_id = $1', [size])).toBe(1);
    const conflict = await save('Owner', size, { ...body, lines: [line(f.oil.id, '0.03')] }, headers);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    // Replay after a later change shows the version as it is now (REPLACED).
    await save('Owner', size, { base_version_id: first.json().version.id, lines: [line(f.oil.id, '0.04')], change_note: 'Less oil' });
    expect((await save('Owner', size, body, headers)).json().version.status).toBe('REPLACED');
  });

  it('8. cost with purchase.view (the average of the receipts, PKQ-313; a purchase record alone and a WIP item without a batch recipe: no rate); without it the cost fields are absent on every recipe route', async () => {
    const before = (await h.ok('Owner', 'GET', `/api/inventory/recipes/${f.menu.pizza.large}`)).json();
    expect(before.active.cost_total).toEqual({ known: '0.00', lines_without_price: 2 });
    await f.receiveCheese();
    const detail = (await h.ok('Owner', 'GET', `/api/inventory/recipes/${f.menu.pizza.large}`)).json();
    const cheese = detail.active.lines.find((l: { item_id: string }) => l.item_id === f.cheese.id);
    expect(cheese.cost).toEqual({ rate: '1450.000000', rate_per_base: '1450.00', line_cost: '261.00', rate_source: 'AVERAGE' });
    const dough = detail.active.lines.find((l: { item_id: string }) => l.item_id === f.dough.id);
    expect(dough.cost).toEqual({ rate: null, rate_per_base: null, line_cost: null, rate_source: null });
    expect(detail.active.cost_total).toEqual({ known: '261.00', lines_without_price: 1 });
    const rates = (await h.ok('Owner', 'GET', `/api/inventory/recipe-rates?item_ids=${f.cheese.id},${f.dough.id}`)).json();
    expect(rates).toEqual(expect.arrayContaining([
      { item_id: f.cheese.id, rate: '1450.000000', rate_per_base: '1450.00', rate_source: 'AVERAGE' },
      { item_id: f.dough.id, rate: null, rate_per_base: null, rate_source: null },
    ]));
    // The Head may see and change recipes but not purchase rates.
    const head = (await h.ok('Head', 'GET', `/api/inventory/recipes/${f.menu.pizza.large}`)).json();
    const walk = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(walk) : v && typeof v === 'object'
      ? Object.entries(v).flatMap(([k, x]) => [k, ...walk(x)]) : []);
    expect(walk(head).filter(k => k === 'cost' || k === 'cost_total')).toEqual([]);
    const review = (await h.ok('Head', 'GET', `/api/inventory/recipe-versions/${head.active.id}`)).json();
    expect(walk(review).filter(k => k === 'cost' || k === 'cost_total')).toEqual([]);
    expect((await h.call('Head', 'GET', `/api/inventory/recipe-rates?item_ids=${f.cheese.id}`)).statusCode).toBe(403);
  });

  it('9. "no recipe" list and counts: active ITEM sizes only; deals never; inactive only with active=false; add-ons on their own tab, not in the header', async () => {
    const missing = (await h.ok('Owner', 'GET', '/api/inventory/recipes?state=MISSING&limit=200')).json() as { target: { id: string; kind: string } }[];
    const ids = missing.map(r => r.target.id);
    expect(ids).toContain(f.menu.pepsi.size);
    expect(ids).not.toContain(f.menu.deal.size);
    expect(missing.every(r => r.target.kind === 'SIZE')).toBe(true);
    const addons = (await h.ok('Owner', 'GET', '/api/inventory/recipes?kind=ADDON')).json() as { target: { id: string } }[];
    expect(addons.map(r => r.target.id)).toContain(f.menu.cheese);
    const summary = (await h.ok('Owner', 'GET', '/api/inventory/recipes/summary')).json();
    const sizes = await h.count(`SELECT count(*) AS n FROM pos_menu_recipe_target WHERE target_kind = 'SIZE' AND active AND branch_id = 'branch-main'`);
    expect(summary.sizes.total_active).toBe(sizes);
    expect(summary.sizes.missing).toBe(missing.length);
    expect(summary.addons).toMatchObject({ total_active: 1, with_recipe: 0 });
    await h.ok('Owner', 'PATCH', `/api/pos/menu/items/${f.menu.pepsi.id}`, { active: false }, 200);
    expect(((await h.ok('Owner', 'GET', '/api/inventory/recipes?state=MISSING&limit=200')).json() as { target: { id: string } }[]).map(r => r.target.id))
      .not.toContain(f.menu.pepsi.size);
    expect(((await h.ok('Owner', 'GET', '/api/inventory/recipes?active=false')).json() as { target: { id: string } }[]).map(r => r.target.id))
      .toContain(f.menu.pepsi.size);
    await h.ok('Owner', 'PATCH', `/api/pos/menu/items/${f.menu.pepsi.id}`, { active: true }, 200);
    // Search, department filter and paging.
    const page = await h.ok('Owner', 'GET', '/api/inventory/recipes?limit=1');
    expect(page.headers['x-next-cursor']).toBeTruthy();
    const next = await h.ok('Owner', 'GET', `/api/inventory/recipes?limit=1&cursor=${String(page.headers['x-next-cursor'])}`);
    expect(next.json()[0].target.id).not.toBe(page.json()[0].target.id);
    expect((await h.call('Owner', 'GET', '/api/inventory/recipes?cursor=broken')).statusCode).toBe(400);
    const juice = (await h.ok('Owner', 'GET', `/api/inventory/recipes?department_id=${f.menu.juiceDept}`)).json() as { target: { department_id: string } }[];
    expect(juice.length).toBeGreaterThan(0);
    expect(juice.every(r => r.target.department_id === f.menu.juiceDept)).toBe(true);
    const waiting = (await h.ok('Owner', 'GET', '/api/inventory/recipes?state=WAITING')).json() as unknown[];
    expect(summary.sizes.waiting).toBe(waiting.length);
    expect((await h.call('Keeper', 'GET', '/api/inventory/recipes')).statusCode).toBe(403);
  });

  it('10. history newest first; any version opens with its diff; the approval queue for the Owner, "My changes" for the proposer', async () => {
    const history = (await h.ok('Manager', 'GET', `/api/inventory/recipes/${f.menu.pizza.large}/versions`)).json() as { version_no: number; status: string }[];
    expect(history.map(v => [v.version_no, v.status])).toEqual([[4, 'WITHDRAWN'], [3, 'REJECTED'], [2, 'ACTIVE'], [1, 'REPLACED']]);
    const v2 = (await h.ok('Manager', 'GET', `/api/inventory/recipes/${f.menu.pizza.large}`)).json().active.id;
    const review = (await h.ok('Manager', 'GET', `/api/inventory/recipe-versions/${v2}`)).json();
    expect(review.diff).toEqual([expect.objectContaining({ item_id: f.cheese.id, before_base: '0.15', after_base: '0.18' })]);
    expect(review.base.version_no).toBe(1);
    const pending = (await save('Manager', f.menu.pizza.large,
      { base_version_id: v2, lines: [line(f.dough.id, '1'), line(f.sauce.id, '0.05')], change_note: 'Sauce instead of cheese' })).json().version.id;
    const queue = (await h.ok('Owner', 'GET', '/api/inventory/recipe-changes')).json();
    expect(queue.map((r: { version_id: string }) => r.version_id)).toContain(pending);
    expect(queue.find((r: { version_id: string }) => r.version_id === pending)).toMatchObject({ lines_added: 1, lines_removed: 1, lines_changed: 0, status: 'PENDING' });
    const mine = (await h.ok('Head', 'GET', '/api/inventory/recipe-changes?status=DECIDED')).json() as
      { proposed_by_name: string; status: string; decided_by_name: string | null; decision_note: string | null }[];
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every(r => r.proposed_by_name === 'Head Person')).toBe(true);
    // Master-agreed addition (8.2): the decider and his note for approved / rejected changes only.
    expect(mine.map(r => [r.status, r.decided_by_name, r.decision_note])).toEqual(expect.arrayContaining([
      ['REJECTED', 'Owner Person', 'no'], ['WITHDRAWN', null, null],
    ]));
    const decided = (await h.ok('Owner', 'GET', '/api/inventory/recipe-changes?status=DECIDED&limit=200')).json() as
      { status: string; decided_by_name: string | null; decision_note: string | null; version_no: number }[];
    expect(decided.find(r => r.status === 'ACTIVE')).toMatchObject({ decided_by_name: 'Owner Person', decision_note: 'ok' });
    expect(decided.find(r => r.status === 'REJECTED' && r.decision_note === 'Too much')).toMatchObject({ decided_by_name: 'Owner2 Person' });
    expect(decided.filter(r => r.status === 'WITHDRAWN').every(r => r.decided_by_name === null && r.decision_note === null)).toBe(true);
    expect(queue.every((r: { decided_by_name: unknown; decision_note: unknown }) => r.decided_by_name === null && r.decision_note === null)).toBe(true);
    expect((await h.call('Keeper', 'GET', '/api/inventory/recipe-changes')).statusCode).toBe(403);
    await h.ok('Manager', 'POST', `/api/inventory/recipe-versions/${pending}/withdraw`, {}, 200);
  });
});

describe('item and location guards, permissions, session user (13.2 items 16, 19, 23)', () => {
  it('19. M-2: the base unit of an item used by a recipe in force cannot change (409 ITEM_IN_ACTIVE_RECIPE)', async () => {
    const response = await h.call('Owner', 'PATCH', `/api/inventory/items/${f.cheese.id}`, { base_uom: f.pcs.name });
    expect([response.statusCode, response.json().error]).toEqual([409, 'ITEM_IN_ACTIVE_RECIPE']);
    await expect(h.admin.query('UPDATE item_master SET active = false WHERE id = $1', [f.cheese.id])).rejects.toThrow(/ITEM_IN_ACTIVE_RECIPE/);
  });

  it('16. permissions: Kitchen starts with production.batch.view only; Manager with the four; recipe.approve never stored; STATION none', async () => {
    const codes = async (role: string) => (await h.admin.query('SELECT permission_code FROM role_permission WHERE role = $1 ORDER BY 1', [role])).rows
      .map(r => r.permission_code as string).filter(code => code.startsWith('recipe.') || code.startsWith('production.'));
    expect(await codes('KITCHEN')).toEqual(['production.batch.view']);
    expect(await codes('MANAGER')).toEqual(['production.batch.record', 'production.batch.view', 'recipe.manage', 'recipe.view']);
    expect(await h.count(`SELECT count(*) AS n FROM role_permission WHERE permission_code = 'recipe.approve'`)).toBe(0);
    expect(await codes('STATION')).toEqual([]);
    const matrix = (await h.ok('Owner', 'GET', '/api/permissions')).json();
    expect(matrix.catalog.find((d: { code: string }) => d.code === 'recipe.approve')).toMatchObject({ owner_only: true });
  });

  it('23. decide / withdraw / save write the session user and his own session; another user\'s session is refused by the database', async () => {
    const v = (await h.ok('Manager', 'GET', `/api/inventory/recipes/${f.menu.pizza.large}`)).json().active.id;
    const pending = (await save('Manager', f.menu.pizza.large,
      { base_version_id: v, lines: [line(f.dough.id, '2'), line(f.cheese.id, '0.18')], change_note: 'Two dough balls' })).json().version.id;
    // A header naming another user changes nothing; a body naming one is refused (strict body).
    expect((await h.call('Owner', 'POST', `/api/inventory/recipe-versions/${pending}/decision`, { decision: 'REJECT', decided_by: h.users.Manager!.id }))
      .statusCode).toBe(400);
    expect((await h.call('Owner', 'POST', `/api/inventory/recipe-versions/${pending}/decision`, { decision: 'REJECT' },
      { 'x-user-id': h.users.Owner2!.id })).statusCode).toBe(200);
    const rows = await audits(pending);
    expect(rows.map(r => [r.action, r.actor_id, r.actor_role])).toEqual([
      ['PROPOSE', h.users.Manager!.id, 'MANAGER'], ['REJECT', h.users.Owner!.id, 'OWNER'],
    ]);
    const sessions = (await h.admin.query('SELECT user_id, id FROM user_session WHERE id = ANY($1::uuid[])', [rows.map(r => r.session_id)])).rows;
    expect(Object.fromEntries(sessions.map(s => [s.id, s.user_id]))).toEqual(Object.fromEntries(rows.map(r => [r.session_id, r.actor_id])));
    expect((await h.admin.query('SELECT decided_by, decided_role FROM menu_recipe_version WHERE id = $1', [pending])).rows[0])
      .toEqual({ decided_by: h.users.Owner!.id, decided_role: 'OWNER' });
    // The database refuses a second audit row of one action and another user's session (3b N-1, N-2).
    const direct = (await h.admin.query(`SELECT id, recipe_id, proposed_by FROM menu_recipe_version WHERE status = 'ACTIVE' AND NOT needs_approval LIMIT 1`)).rows[0];
    const otherSession = (await h.admin.query('SELECT id FROM user_session WHERE user_id <> $1 LIMIT 1', [direct.proposed_by])).rows[0].id;
    const insert = (session: string | null) => h.runtime.query(
      `INSERT INTO menu_recipe_audit (id, branch_id, version_id, recipe_id, action, actor_id, session_id, after_data)
       VALUES (gen_random_uuid(), 'branch-main', $1, $2, 'ACTIVATE', $3, $4, '{}')`, [direct.id, direct.recipe_id, direct.proposed_by, session]);
    await expect(insert(otherSession)).rejects.toThrow(/AUDIT_ACTOR_MISMATCH: the session is not the actor's/);
    await expect(insert(null)).rejects.toThrow(/menu_recipe_audit_one_per_action/);
  });
});
