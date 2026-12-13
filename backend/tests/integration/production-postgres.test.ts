import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mapLinkRace } from '../../src/pos/persistence/setup-store.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * PRD-0 batches and the department stock locations through the API on real
 * PostgreSQL (docs/engineering/rcp-1-prd-0-contract.md 13.2 items 11 – 15,
 * 17, 21, 23).
 */
const h = createHarness('rcp1prd');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
}, 120_000);
afterAll(() => h.tearDown());

const balance = async (itemId: string, locationId: string) => Number((await h.admin.query(
  'SELECT COALESCE(sum(quantity_delta), 0) AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [itemId, locationId])).rows[0].b);
const record = (who: string, body: Record<string, unknown>, headers: Record<string, string> = key()) => h.call(who, 'POST', '/api/inventory/batches', body, headers);
const reverse = (who: string, id: string, reason = 'Wrong count entered', headers = key()) =>
  h.call(who, 'POST', `/api/inventory/batches/${id}/reverse`, { reason }, headers);
/** Moves a batch to yesterday (test-only: the schema owner bypasses the insert-only trigger in this disposable schema). */
async function makeYesterday(batchId: string) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query('UPDATE production_batch SET business_date = business_date - 1 WHERE id = $1', [batchId]);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

describe('batch entry (13.2 item 13)', () => {
  it('the Upper Kitchen login with "Record batches" records 20 dough balls once; replay; conflict; refusals', async () => {
    expect((await record('UpperNoGrant', { item_id: f.dough.id, quantity: '20' })).statusCode).toBe(403);
    const headers = key();
    const first = await record('Upper', { item_id: f.dough.id, quantity: '20', note: 'Morning batch' }, headers);
    expect(first.statusCode).toBe(201);
    const row = first.json();
    expect(row).toMatchObject({
      kind: 'BATCH', batch_number: expect.stringMatching(/^PB-\d{6,}$/), location: { id: f.upper.id }, item: { id: f.dough.id, base_uom: f.pcs.name },
      quantity: '20', quantity_base: '20', note: 'Morning batch', reversal_of: null, reversed_by: null,
      recorded_by: { id: h.users.Upper!.id, role: 'KITCHEN' }, can_reverse: true,
    });
    expect(Object.keys(row)).not.toContain('balance');
    expect(await balance(f.dough.id, f.upper.id)).toBe(20);
    const again = await record('Upper', { item_id: f.dough.id, quantity: '20', note: 'Morning batch' }, headers);
    expect([again.statusCode, again.headers['idempotent-replay'], again.json().id]).toEqual([201, 'true', row.id]);
    expect(await balance(f.dough.id, f.upper.id)).toBe(20);
    const conflict = await record('Upper', { item_id: f.dough.id, quantity: '25' }, headers);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    const refusals: [string, Record<string, unknown>, number, string][] = [
      ['Upper', { location_id: f.lower.id, item_id: f.dough.id, quantity: '1' }, 404, 'LOCATION_NOT_FOUND'],
      ['Upper', { item_id: f.cheese.id, quantity: '1' }, 409, 'BATCH_ITEM_NOT_WIP'],
      ['Manager', { location_id: f.store.id, item_id: f.dough.id, quantity: '1' }, 409, 'BATCH_LOCATION_NOT_KITCHEN'],
      ['Manager', { location_id: f.freezer.id, item_id: f.dough.id, quantity: '1' }, 409, 'BATCH_LOCATION_NOT_KITCHEN'],
      ['Upper', { item_id: f.dough.id, quantity: '0' }, 400, 'VALIDATION_ERROR'],
      ['Upper', { item_id: f.dough.id, quantity: '1', pack_variant_id: f.cheeseBlock }, 409, 'BATCH_PACK_INVALID'],
      ['Upper', { item_id: f.chicken.id, quantity: '1' }, 403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY'],
      ['Manager', { item_id: f.dough.id, quantity: '1' }, 400, 'LOCATION_REQUIRED'],
      ['Upper', { item_id: '00000000-0000-4000-8000-000000000001', quantity: '1' }, 404, 'ITEM_NOT_FOUND'],
      ['Upper', { item_id: f.dough.id, quantity: '1', note: `bad ${String.fromCodePoint(0x2067)} note` }, 400, 'VALIDATION_ERROR'],
    ];
    for (const [who, body, status, error] of refusals) {
      const response = await record(who, body);
      expect({ body, status: response.statusCode, error: response.json().error }).toEqual({ body, status, error });
    }
    expect((await record('Upper', { item_id: f.dough.id, quantity: '1' }, {})).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const chicken = await record('Manager', { location_id: f.upper.id, item_id: f.chicken.id, quantity: '5' });
    expect(chicken.statusCode).toBe(201);
    // Store Keeper (granted) at any kitchen; a pack: 2 trays of 10 = 20.
    const keeper = await record('Keeper', { location_id: f.upper.id, item_id: f.dough.id, quantity: '2', pack_variant_id: f.doughTray });
    expect(keeper.json()).toMatchObject({ quantity: '2', quantity_base: '20', pack_label: expect.stringMatching(/ of 10 /) });
    expect(await balance(f.dough.id, f.upper.id)).toBe(40);
    // Audit rows: one per batch, the recorder's role and own session (3b N-1, N-2).
    const audit = (await h.admin.query('SELECT action, actor_id, actor_role, session_id FROM production_audit WHERE batch_id = $1', [row.id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'RECORD', actor_id: h.users.Upper!.id, actor_role: 'KITCHEN' });
    expect((await h.admin.query('SELECT user_id FROM user_session WHERE id = $1', [audit[0].session_id])).rows[0].user_id).toBe(h.users.Upper!.id);
    expect((await h.admin.query('SELECT actor_role FROM stock_movement_audit sma JOIN production_batch b ON b.stock_movement_id = sma.stock_movement_id WHERE b.id = $1',
      [row.id])).rows[0].actor_role).toBe('KITCHEN');
    await expect(h.runtime.query(
      `INSERT INTO production_audit (id, branch_id, batch_id, action, actor_id, after_data) VALUES (gen_random_uuid(), 'branch-main', $1, 'RECORD', $2, '{}')`,
      [row.id, h.users.Upper!.id])).rejects.toThrow(/production_audit_one_per_batch/);
  });

  it('17. the ledger lists the batch with its PB number; GET one; the list is the Kitchen login\'s own kitchen only', async () => {
    const ledger = (await h.ok('Owner', 'GET', `/api/inventory/stock/movements?movement_type=PRODUCTION_OUTPUT&item_id=${f.dough.id}`)).json();
    expect(ledger.length).toBeGreaterThan(0);
    expect(ledger.every((r: { movement_type: string; batch_number: string }) => r.movement_type === 'PRODUCTION_OUTPUT' && /^PB-/.test(r.batch_number))).toBe(true);
    // Master-agreed addition (8.8): batch_number on production rows only, null on every other row.
    const all = (await h.ok('Owner', 'GET', '/api/inventory/stock/movements?limit=500')).json() as { movement_type: string; batch_number: string | null }[];
    expect(all.filter(r => r.movement_type.startsWith('PRODUCTION_')).every(r => /^PB-\d{6,}$/.test(r.batch_number ?? ''))).toBe(true);
    expect(all.filter(r => !r.movement_type.startsWith('PRODUCTION_')).every(r => r.batch_number === null)).toBe(true);
    const list = (await h.ok('Upper', 'GET', '/api/inventory/batches')).json() as { location: { id: string } }[];
    expect(list.length).toBeGreaterThan(0);
    expect(list.every(r => r.location.id === f.upper.id)).toBe(true);
    expect((await h.ok('Pizza', 'GET', `/api/inventory/batches?location_id=${f.upper.id}`)).json()).toEqual([]);
    expect((await h.call('Pizza', 'GET', `/api/inventory/batches/${(list[0] as unknown as { id: string }).id}`)).statusCode).toBe(404);
    expect((await h.ok('Manager', 'GET', '/api/inventory/batches?kind=BATCH&limit=1')).headers['x-next-cursor']).toBeTruthy();
    const items = (await h.ok('Upper', 'GET', '/api/inventory/batch-items')).json() as { item_id: string; packs: unknown[]; last_used_at: string | null }[];
    expect(items[0]!.item_id).toBe(f.dough.id);
    expect(items[0]!.last_used_at).not.toBeNull();
    expect(items.map(i => i.item_id)).not.toContain(f.cheese.id);
    expect((await h.call('Pizza', 'GET', '/api/inventory/batch-items')).statusCode).toBe(403);
  });
});

describe('reversal (13.2 item 14, PKQ-76, MINOR-6, m-2)', () => {
  it('reverses with a reason; twice -> BATCH_ALREADY_REVERSED; a reversal is not reversed; a reason is required', async () => {
    const batch = (await record('Upper', { item_id: f.sauce.id, quantity: '3' })).json();
    expect((await h.call('Upper', 'POST', `/api/inventory/batches/${batch.id}/reverse`, {}, key())).json().error).toBe('REASON_REQUIRED');
    const reversal = await reverse('Upper', batch.id);
    expect(reversal.statusCode).toBe(201);
    expect(reversal.json()).toMatchObject({ kind: 'REVERSAL', reason: 'Wrong count entered', reversal_of: { id: batch.id }, quantity_base: '3', can_reverse: false });
    expect(await balance(f.sauce.id, f.upper.id)).toBe(0);
    const original = (await h.ok('Upper', 'GET', `/api/inventory/batches/${batch.id}`)).json();
    expect(original).toMatchObject({ quantity: '3', reversed_by: { batch_number: reversal.json().batch_number, by_name: 'Upper Person' }, can_reverse: false });
    const twice = await reverse('Upper', batch.id);
    expect([twice.statusCode, twice.json().error, twice.json().reversal.id]).toEqual([409, 'BATCH_ALREADY_REVERSED', reversal.json().id]);
    expect((await reverse('Manager', reversal.json().id)).json().error).toBe('BATCH_IS_REVERSAL');
  });

  it('15. after 20 were sent to Pizza the reversal would go below zero (no figures without stock.view); Pizza +20, Upper -20, no raw item moves', async () => {
    const batch = (await record('Upper', { item_id: f.dough.id, quantity: '50' })).json();
    const upperBefore = await balance(f.dough.id, f.upper.id);
    const sent = await h.call('Upper', 'POST', '/api/inventory/transfers', { from_location_id: f.upper.id, to_location_id: f.pizzaLoc.id,
      lines: [{ item_id: f.dough.id, quantity: String(upperBefore) }] });
    expect(sent.statusCode).toBe(201);
    expect((await h.call('UpperNoGrant', 'POST', '/api/inventory/transfers', { from_location_id: f.upper.id, to_location_id: f.pizzaLoc.id,
      lines: [{ item_id: f.dough.id, quantity: '1' }] })).statusCode).toBe(403);
    const transfer = sent.json();
    const received = await h.call('Pizza', 'POST', `/api/inventory/transfers/${transfer.id}/receive`,
      { lines: transfer.lines.map((l: { id: string; sent_quantity: string }) => ({ line_id: l.id, received_quantity: l.sent_quantity })) });
    expect(received.statusCode).toBe(200);
    expect(await balance(f.dough.id, f.upper.id)).toBe(0);
    expect(await balance(f.dough.id, f.pizzaLoc.id)).toBe(upperBefore);
    expect(await balance(f.cheese.id, f.upper.id)).toBe(0);
    const transferRows = (await h.ok('Owner', 'GET', `/api/inventory/stock/movements?movement_type=TRANSFER_OUT,TRANSFER_IN&item_id=${f.dough.id}`)).json() as
      { batch_number: string | null }[];
    expect(transferRows.length).toBe(2);
    expect(transferRows.every(r => r.batch_number === null)).toBe(true);
    const blind = await reverse('Upper', batch.id);
    expect([blind.statusCode, blind.json().error]).toEqual([409, 'REVERSAL_WOULD_GO_NEGATIVE']);
    expect(blind.json()).not.toHaveProperty('balance');
    const seen = await reverse('Owner', batch.id);
    expect(seen.json()).toMatchObject({ error: 'REVERSAL_WOULD_GO_NEGATIVE', balance: '0', quantity_base: '50' });
    // Record the correct batch first, then reverse this one.
    await record('Upper', { item_id: f.dough.id, quantity: '50' });
    expect((await reverse('Upper', batch.id)).statusCode).toBe(201);
  });

  it('PKQ-76 and MINOR-6: yesterday\'s batch only by Owner / Manager; a Manager\'s batch or an approval item\'s only by Owner / Manager; can_reverse follows', async () => {
    const old = (await record('Upper', { item_id: f.sauce.id, quantity: '2' })).json();
    await makeYesterday(old.id);
    expect((await h.ok('Upper', 'GET', `/api/inventory/batches/${old.id}`)).json().can_reverse).toBe(false);
    expect((await h.ok('Manager', 'GET', `/api/inventory/batches/${old.id}`)).json().can_reverse).toBe(true);
    expect((await reverse('Upper', old.id)).json().error).toBe('BATCH_REVERSAL_DAY_PASSED');
    expect((await reverse('Manager', old.id)).statusCode).toBe(201);
    const managers = (await record('Manager', { location_id: f.upper.id, item_id: f.sauce.id, quantity: '2' })).json();
    expect((await h.ok('Upper', 'GET', `/api/inventory/batches/${managers.id}`)).json().can_reverse).toBe(false);
    expect((await reverse('Upper', managers.id)).json().error).toBe('BATCH_REVERSAL_OWNER_MANAGER_ONLY');
    expect((await reverse('Keeper', managers.id)).json().error).toBe('BATCH_REVERSAL_OWNER_MANAGER_ONLY');
    expect((await reverse('Owner', managers.id)).statusCode).toBe(201);
    // A batch of an item marked "needs kitchen approval" after it was recorded.
    const own = (await record('Upper', { item_id: f.sauce.id, quantity: '2' })).json();
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${f.sauce.id}`, { needs_kitchen_approval: true }, 200);
    expect((await reverse('Upper', own.id)).json().error).toBe('BATCH_REVERSAL_OWNER_MANAGER_ONLY');
    expect((await reverse('Manager', own.id)).statusCode).toBe(201);
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${f.sauce.id}`, { needs_kitchen_approval: false }, 200);
  });

  it('m-2: after the pack\'s factor changed and the pack was switched off the reversal takes back the stored base quantity', async () => {
    const batch = (await record('Upper', { item_id: f.dough.id, quantity: '1', pack_variant_id: f.doughTray })).json();
    expect(batch.quantity_base).toBe('10');
    await h.admin.query('UPDATE pack_variant SET conversion_factor = 12, active = false WHERE id = $1', [f.doughTray]).catch(async () => {
      // The pack identity is immutable: switch it off only (the factor guard is the database's).
      await h.admin.query('UPDATE pack_variant SET active = false WHERE id = $1', [f.doughTray]);
    });
    const before = await balance(f.dough.id, f.upper.id);
    const reversal = await reverse('Upper', batch.id);
    expect(reversal.statusCode).toBe(201);
    expect(reversal.json().quantity_base).toBe('10');
    expect(await balance(f.dough.id, f.upper.id)).toBe(before - 10);
  });
});

describe('department stock locations (13.2 items 11, 12, 21)', () => {
  const patch = (who: string, body: Record<string, unknown>, dept = f.menu.pizzaDept) => h.call(who, 'PATCH', `/api/pos/departments/${dept}`, body);

  it('11. link Pizza to its KITCHEN location (menu version raised, menu_audit); refusals', async () => {
    const version = await h.menuVersion();
    const linked = await patch('Manager', { stock_location_id: f.pizzaLoc.id });
    expect(linked.statusCode).toBe(200);
    expect(linked.json()).toMatchObject({ id: f.menu.pizzaDept, stock_location_id: f.pizzaLoc.id });
    expect(BigInt(await h.menuVersion())).toBeGreaterThan(BigInt(version));
    const audit = (await h.admin.query(`SELECT before_data, after_data FROM menu_audit WHERE entity_id = $1 AND action = 'UPDATE' ORDER BY occurred_at DESC LIMIT 1`,
      [f.menu.pizzaDept])).rows[0];
    expect([audit.before_data.stock_location_id, audit.after_data.stock_location_id]).toEqual([null, f.pizzaLoc.id]);
    const list = (await h.ok('Manager', 'GET', '/api/pos/departments')).json() as { id: string; stock_location_id: string | null }[];
    expect(list.find(d => d.id === f.menu.pizzaDept)!.stock_location_id).toBe(f.pizzaLoc.id);
    expect((await patch('Manager', { stock_location_id: f.store.id }, f.menu.juiceDept)).json().error).toBe('DEPARTMENT_LOCATION_NOT_KITCHEN');
    const taken = await patch('Manager', { stock_location_id: f.pizzaLoc.id }, f.menu.juiceDept);
    expect(taken.json()).toMatchObject({ error: 'DEPARTMENT_LOCATION_TAKEN', department_name: expect.stringContaining('Pizza') });
    expect((await patch('Manager', { stock_location_id: '00000000-0000-4000-8000-000000000001' }, f.menu.juiceDept)).json().error).toBe('LOCATION_NOT_FOUND');
    const off = await h.call('Owner', 'PATCH', `/api/inventory/locations/${f.pizzaLoc.id}`, { active: false });
    expect(off.json()).toMatchObject({ error: 'LOCATION_LINKED_TO_DEPARTMENT', department_name: expect.stringContaining('Pizza') });
    expect((await patch('Upper', { stock_location_id: f.biryaniLoc.id }, f.menu.juiceDept)).statusCode).toBe(403);
  });

  it('build review MINOR-1: an inactive department is checked too (STORE / FREEZER 409, unknown / other branch 404, taken 409, never 500)', async () => {
    const closed = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Closed') }, 201)).json().id as string;
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${closed}`, { active: false }, 200);
    const otherBranch = randomUUID();
    await h.admin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-other', $2, 'KITCHEN')`, [otherBranch, uniq('Other kitchen')]);
    const cases: [string, number, string][] = [
      [f.store.id, 409, 'DEPARTMENT_LOCATION_NOT_KITCHEN'],
      [f.freezer.id, 409, 'DEPARTMENT_LOCATION_NOT_KITCHEN'],
      ['00000000-0000-4000-8000-000000000002', 404, 'LOCATION_NOT_FOUND'],
      [otherBranch, 404, 'LOCATION_NOT_FOUND'],
      [f.pizzaLoc.id, 409, 'DEPARTMENT_LOCATION_TAKEN'],
    ];
    for (const [location, status, error] of cases) {
      const answer = await patch('Manager', { stock_location_id: location }, closed);
      expect([answer.statusCode, answer.json().error]).toEqual([status, error]);
      // The same with the department switched on in the same PATCH.
      const both = await patch('Manager', { stock_location_id: location, active: true }, closed);
      expect([both.statusCode, both.json().error]).toEqual([status, error]);
    }
    // An inactive department may hold a switched-off KITCHEN location; switching the department on then needs it active.
    const old = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Old kitchen'), location_type: 'KITCHEN' }, 201)).json().id as string;
    await h.ok('Owner', 'PATCH', `/api/inventory/locations/${old}`, { active: false }, 200);
    expect((await patch('Manager', { stock_location_id: old, active: true }, closed)).json().error).toBe('LOCATION_INACTIVE');
    expect((await patch('Manager', { stock_location_id: old }, closed)).json()).toMatchObject({ active: false, stock_location_id: old });
    expect((await patch('Manager', { active: true }, closed)).json().error).toBe('LOCATION_INACTIVE');
    expect((await patch('Manager', { stock_location_id: null }, closed)).json().stock_location_id).toBeNull();
    // The trigger (2.2) checks the type with the department inactive; the (location, branch) key refuses another branch -> mapped to 404.
    await expect(h.admin.query('UPDATE pos_department SET stock_location_id = $2 WHERE id = $1', [closed, f.freezer.id])).rejects.toThrow(/DEPARTMENT_LOCATION_NOT_KITCHEN/);
    const fk = await h.admin.query('UPDATE pos_department SET stock_location_id = $2 WHERE id = $1', [closed, otherBranch]).then(() => null, (error: unknown) => error);
    expect(fk).toMatchObject({ code: '23503', constraint: 'pos_department_stock_location' });
    expect(mapLinkRace(fk)).toMatchObject({ status: 404, code: 'LOCATION_NOT_FOUND' });
  });

  it('build review Nit-2: the link in a department PATCH needs location.view (403); other fields do not', async () => {
    await h.addUser('SetupOnly', 'MANAGER', { overrides: [['location.view', 'DENY']] });
    const linked = await patch('SetupOnly', { stock_location_id: f.biryaniLoc.id }, f.menu.drinksDept);
    expect([linked.statusCode, linked.json().error]).toEqual([403, 'FORBIDDEN']);
    expect((await patch('SetupOnly', { stock_location_id: null }, f.menu.drinksDept)).statusCode).toBe(403);
    expect((await patch('SetupOnly', { sort_order: 7 }, f.menu.drinksDept)).statusCode).toBe(200);
  });

  it('21. m-6: a change or clear while a day is open -> DEPARTMENT_LOCATION_DAY_OPEN; a first link -> 200; after the close a change is allowed', async () => {
    const day = (await h.ok('Manager', 'POST', '/api/pos/days/start', {})).json();
    expect((await patch('Manager', { stock_location_id: f.biryaniLoc.id })).json().error).toBe('DEPARTMENT_LOCATION_DAY_OPEN');
    expect((await patch('Manager', { stock_location_id: null })).json().error).toBe('DEPARTMENT_LOCATION_DAY_OPEN');
    expect((await patch('Manager', { name: 'Pizza renamed while open' })).statusCode).toBe(200);
    const first = await patch('Manager', { stock_location_id: f.biryaniLoc.id }, f.menu.juiceDept);
    expect([first.statusCode, first.json().stock_location_id]).toEqual([200, f.biryaniLoc.id]);
    await h.ok('Manager', 'POST', `/api/pos/days/${day.id}/close`, {}, 200);
    expect((await patch('Manager', { stock_location_id: null }, f.menu.juiceDept)).json().stock_location_id).toBeNull();
  });

  it('12. one Kitchen login per department location: the Pizza login raises demands for Pizza only and receives there (unchanged Kitchen scope)', async () => {
    const own = await h.call('Pizza', 'POST', '/api/inventory/requisitions', { lines: [{ item_id: f.cheese.id, quantity: '2' }] });
    expect([own.statusCode, own.json().kitchen_location_id]).toEqual([201, f.pizzaLoc.id]);
    const other = await h.call('Pizza', 'POST', '/api/inventory/requisitions', { kitchen_location_id: f.upper.id, lines: [{ item_id: f.cheese.id, quantity: '2' }] });
    expect([other.statusCode, other.json().error]).toEqual([403, 'NOT_YOUR_KITCHEN']);
  });
});
