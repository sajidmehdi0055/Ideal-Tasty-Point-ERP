import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { runInSharedTransaction } from '../../src/inventory/persistence/transaction.js';
import { NotificationEventProcessor } from '../../src/notifications/persistence/notification-worker.js';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * Mahir slice 6.9, the kitchen "stock low" notification inside the transactions that move stock
 * (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 4a, 8.8; PKQ-219), through the real routes on real
 * PostgreSQL as the runtime role.
 */
const h = createHarness('mahir69al');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const post = async (url: string, body: unknown, status = 201, who = 'Owner', headers: Record<string, string> = {}): Promise<Json> =>
  (await h.ok(who, 'POST', url, body, status, headers)).json();
const raw = async (name = 'Raw'): Promise<Json & { id: string }> =>
  await post('/api/inventory/items', { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: f.kg.name, brand: 'House' }) as Json & { id: string };
const opening = (item: string, location: string, quantity: string) => post('/api/inventory/stock/opening', { item_id: item, location_id: location, quantity });
const adjust = (item: string, location: string, delta: string) =>
  post('/api/inventory/stock/adjustments', { item_id: item, location_id: location, quantity_delta: delta, reason: 'Test change' });
const setAlert = (item: string, kitchen: string, alert: string | null, who = 'Owner') =>
  h.ok(who, 'PATCH', `/api/inventory/items/${item}`, { kitchen_levels: [{ location_id: kitchen, alert_qty: alert, reorder_qty: null, max_qty: null }] });
/** An item with stock and an alert level at a kitchen. */
async function watched(quantity: string, alert: string, kitchen = f.upper.id): Promise<Json & { id: string }> {
  const item = await raw();
  await opening(item.id, kitchen, quantity);
  await setAlert(item.id, kitchen, alert);
  return item;
}
const state = async (item: string, kitchen = f.upper.id) => (await h.admin.query(
  'SELECT below_alert FROM item_kitchen_level WHERE item_id = $1 AND location_id = $2', [item, kitchen])).rows[0]?.below_alert as boolean | undefined;
const events = async (item: string) => (await h.admin.query(
  `SELECT location_id, dedupe_key, actor_id, entity_type, facts FROM outbox_event WHERE event_type = 'stock.below_alert' AND entity_id = $1 ORDER BY entity_seq`, [item])).rows as Json[];
const kitchenStock = async (item: string, kitchen: string) => (await h.ok('Owner', 'GET', `/api/inventory/items/${item}?kitchen_levels=true`)).json()
  .kitchen_levels.find((row: Json) => row.location_id === kitchen).stock as string | null;
const sendGoods = (from: string, to: string, item: string, quantity: string) =>
  post('/api/inventory/transfers', { from_location_id: from, to_location_id: to, confirmNegative: true, lines: [{ item_id: item, quantity }] });
const receiveGoods = (transfer: Json, quantity: string, reason?: string) => post(`/api/inventory/transfers/${transfer.id}/receive`,
  { confirmNegative: true, lines: [{ line_id: transfer.lines[0].id, received_quantity: quantity, ...(reason ? { variance_reason: reason } : {}) }] }, 200);
const drain = async () => {
  const processor = new NotificationEventProcessor(h.runtime, h.identityRepository, 'main', { warn: () => {}, error: () => {} }, {}, { delaySeconds: 0 });
  while (await processor.processOne()) { /* drain */ }
};
const deadlocks = async () => {
  await sleep(1200); // the counters of a backend are flushed at most once a second
  return h.count('SELECT deadlocks AS n FROM pg_stat_database WHERE datname = current_database()');
};
/** Pizza Large: 1 dough ball and 0.15 kg cheese at the Pizza kitchen. */
async function order(): Promise<Json> {
  return post('/api/pos/orders', { pos_counter_id: f.menu.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '1600.00',
    lines: [{ kind: 'ITEM', size_id: f.menu.pizza.large, quantity: 1, expected_line_total: '1600.00' }] }, 201, 'Cashier', { 'idempotency-key': `k-${randomUUID()}` });
}
const ticket = (sale: Json) => sale.tickets.find((t: Json) => t.department_id === f.menu.pizzaDept).id as string;
/** The Ready taps go round several screens: one login may tap only a few times a second. */
const SCREENS = ['PizzaScreen', 'PizzaScreen2', 'PizzaScreen3', 'PizzaScreen4', 'PizzaScreen5', 'PizzaScreen6'];
let tap = 0;
const ready = (sale: Json) => h.ok(SCREENS[(tap += 1) % SCREENS.length]!, 'POST', `/api/kds/tickets/${ticket(sale)}/ready`, {}, 200);
const cheeseNow = async () => Number((await h.admin.query('SELECT COALESCE(sum(quantity_delta), 0) AS q FROM stock_movement WHERE item_id = $1 AND location_id = $2',
  [f.cheese.id, f.pizzaLoc.id])).rows[0].q);
/** Cheese at Pizza to exactly `quantity`, level `alert`, set silently. */
async function cheeseAt(quantity: number, alert: string): Promise<number> {
  await setAlert(f.cheese.id, f.pizzaLoc.id, null);
  const delta = quantity - await cheeseNow();
  if (Math.abs(delta) > 1e-9) await adjust(f.cheese.id, f.pizzaLoc.id, delta.toFixed(6));
  await setAlert(f.cheese.id, f.pizzaLoc.id, alert);
  return (await events(f.cheese.id)).length;
}

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('Cashier', 'CASHIER');
  for (const screen of SCREENS) await h.addUser(screen, 'STATION', { department: f.menu.pizzaDept });
  const grants: [string, 'GRANT'][] = [['stock.view', 'GRANT'], ['stock.level.alert', 'GRANT']];
  await h.addUser('UpperAlert', 'KITCHEN', { kitchen: f.upper.id, overrides: grants });
  await h.addUser('PizzaAlert', 'KITCHEN', { kitchen: f.pizzaLoc.id, overrides: grants });
  await h.addUser('FarManager', 'MANAGER', { branch: 'branch-two' });
  await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.pizzaDept}`, { stock_location_id: f.pizzaLoc.id }, 200);
  await h.ok('Owner', 'PUT', `/api/inventory/recipes/${f.menu.pizza.large}`, { base_version_id: null, lines: [
    { item_id: f.dough.id, pack_variant_id: null, quantity: '1' }, { item_id: f.cheese.id, pack_variant_id: null, quantity: '0.15' }] }, 200, key());
  await opening(f.cheese.id, f.pizzaLoc.id, '5');
  await opening(f.dough.id, f.pizzaLoc.id, '1000');
  await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201);
  await h.ok('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: f.menu.counter, opening_float: '0' }, 201);
}, 180_000);
afterAll(() => h.tearDown());

describe('the crossing (D-13)', () => {
  it('exactly at the alert: none; below: one with key, kitchen, facts and no quantity; further down: none; up and down again: a second', async () => {
    const item = await watched('10', '5');
    await adjust(item.id, f.upper.id, '-5');
    expect([await state(item.id), await events(item.id)]).toEqual([false, []]);
    await adjust(item.id, f.upper.id, '-1');
    const seq = (await h.admin.query('SELECT max(ledger_seq)::text AS s FROM stock_movement WHERE item_id = $1', [item.id])).rows[0].s;
    const [first, ...none] = await events(item.id);
    expect(none).toEqual([]);
    expect(first).toEqual({ location_id: f.upper.id, dedupe_key: `low:${item.id}:${f.upper.id}:${seq}`, actor_id: null, entity_type: 'STOCK_POSITION',
      facts: { item_id: item.id, item_code: item.item_code, item_name: item.item_name, kitchen_id: f.upper.id, kitchen_name: f.upper.name } });
    await adjust(item.id, f.upper.id, '-1');
    expect([await state(item.id), (await events(item.id)).length]).toEqual([true, 1]);
    await adjust(item.id, f.upper.id, '2'); // 5: back at the alert
    expect([await state(item.id), (await events(item.id)).length]).toEqual([false, 1]);
    await adjust(item.id, f.upper.id, '-0.000001');
    expect([await state(item.id), (await events(item.id)).length]).toEqual([true, 2]);
  });

  it('text, link and lock-screen payload name the kitchen, never a quantity or level', async () => {
    const item = await watched('7.25', '6.5');
    await adjust(item.id, f.upper.id, '-1.125');
    await drain();
    const rows = (await h.admin.query(`SELECT DISTINCT title, body, payload, link, kind FROM notification WHERE entity_id = $1`, [item.id])).rows;
    expect(rows).toEqual([{ title: `Stock low: ${item.item_name} at ${f.upper.name}`, body: `${item.item_code} · below its alert level`, kind: 'INFO',
      payload: { item_code: item.item_code, item_name: item.item_name, kitchen_name: f.upper.name }, link: `/stock/reports/low-stock?place=${f.upper.id}` }]);
    expect(JSON.stringify([rows, await events(item.id)])).not.toMatch(/7\.25|6\.5|6\.125|1\.125/);
  });

  it('down and up again inside one transaction: nothing; a rollback after the movement: no event, state and stock unchanged', async () => {
    const item = await watched('10', '5');
    const stock = new PgStockRepository(h.runtime);
    const owner = await h.contextOf(h.users.Owner!.id);
    const change = (delta: string) => stock.createAdjustment({ item_id: item.id, location_id: f.upper.id, quantity_delta: delta, reason: 'Shared' }, owner);
    await runInSharedTransaction(h.runtime, async () => { await change('-8'); await change('8'); }, { liveDataBulk: false });
    expect([await state(item.id), await events(item.id)]).toEqual([false, []]);
    await expect(runInSharedTransaction(h.runtime, async () => { await change('-8'); throw new Error('stop'); }, { liveDataBulk: false })).rejects.toThrow('stop');
    expect([await state(item.id), await events(item.id), await kitchenStock(item.id, f.upper.id)]).toEqual([false, [], '10.000000']);
  });

  it('an error in the step fails the movement (nothing swallowed) and rolls everything back', async () => {
    const item = await watched('10', '5');
    await h.admin.query(`CREATE FUNCTION test_refuse_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'outbox down'; END $$`);
    await h.admin.query('CREATE TRIGGER test_refuse_event BEFORE INSERT ON outbox_event FOR EACH ROW EXECUTE FUNCTION test_refuse_event()');
    try {
      const answer = await h.call('Owner', 'POST', '/api/inventory/stock/adjustments', { item_id: item.id, location_id: f.upper.id, quantity_delta: '-8', reason: 'Fails' });
      expect(answer.statusCode).toBe(500);
      expect(answer.body).not.toContain('outbox down');
    } finally {
      await h.admin.query('DROP TRIGGER test_refuse_event ON outbox_event');
      await h.admin.query('DROP FUNCTION test_refuse_event()');
    }
    expect([await state(item.id), await events(item.id), await kitchenStock(item.id, f.upper.id)]).toEqual([false, [], '10.000000']);
  });
});

describe('transfers and the kitchen\'s freezer (D-1)', () => {
  it('into the kitchen counts on receive, out of it on send, a cancel brings it back', async () => {
    const item = await watched('10', '5');
    await opening(item.id, f.store.id, '50');
    const out = await sendGoods(f.upper.id, f.store.id, item.id, '6');
    expect([await state(item.id), (await events(item.id)).length]).toEqual([true, 1]);
    await post(`/api/inventory/transfers/${out.id}/cancel`, { reason: 'Not needed' }, 200);
    expect([await state(item.id), (await events(item.id)).length]).toEqual([false, 1]);
    await receiveGoods(await sendGoods(f.upper.id, f.store.id, item.id, '6'), '6');
    expect([await state(item.id), (await events(item.id)).length]).toEqual([true, 2]);
    const inbound = await sendGoods(f.store.id, f.upper.id, item.id, '3');
    expect([await state(item.id), await kitchenStock(item.id, f.upper.id)]).toEqual([true, '4.000000']);
    await receiveGoods(inbound, '3');
    expect([await state(item.id), await kitchenStock(item.id, f.upper.id), (await events(item.id)).length]).toEqual([false, '7.000000', 2]);
  });

  it('kitchen to its freezer and back: nothing on send or receive; received 0: crosses; received less: the loss crosses', async () => {
    const item = await watched('10', '5');
    const there = await sendGoods(f.upper.id, f.freezer.id, item.id, '9');
    expect([await state(item.id), await kitchenStock(item.id, f.upper.id)]).toEqual([false, '10.000000']);
    await receiveGoods(there, '9');
    const back = await sendGoods(f.freezer.id, f.upper.id, item.id, '9');
    expect([await state(item.id), await kitchenStock(item.id, f.upper.id)]).toEqual([false, '10.000000']);
    await receiveGoods(back, '9');
    expect(await events(item.id)).toEqual([]);
    const lost = await sendGoods(f.upper.id, f.freezer.id, item.id, '9');
    await receiveGoods(lost, '0', 'Lost on the way');
    expect([await state(item.id), await kitchenStock(item.id, f.upper.id)]).toEqual([true, '1.000000']);
    expect((await events(item.id)).map(e => e.location_id)).toEqual([f.upper.id]);
    const short = await watched('10', '9');
    await receiveGoods(await sendGoods(f.upper.id, f.freezer.id, short.id, '9'), '7', 'Bag torn');
    expect([await state(short.id), (await events(short.id)).length]).toEqual([true, 1]);
  });

  it('a movement at the freezer names the kitchen as the place', async () => {
    const item = await raw();
    await opening(item.id, f.freezer.id, '10');
    await setAlert(item.id, f.upper.id, '5');
    await adjust(item.id, f.freezer.id, '-6');
    expect(await events(item.id)).toMatchObject([{ location_id: f.upper.id, facts: { kitchen_id: f.upper.id, kitchen_name: f.upper.name } }]);
  });
});

describe('through every writer', () => {
  it('a sale (Ready) crosses once, a take-back brings it back', async () => {
    const before = await cheeseAt(1, '0.9');
    const sale = await order();
    await ready(sale);
    expect([await state(f.cheese.id, f.pizzaLoc.id), (await events(f.cheese.id)).length]).toEqual([true, before + 1]);
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticket(sale)}/recall`, {}, 200);
    expect([await state(f.cheese.id, f.pizzaLoc.id), (await events(f.cheese.id)).length]).toEqual([false, before + 1]);
    await ready(sale);
    expect((await events(f.cheese.id)).length).toBe(before + 2);
  });

  it('a batch takes its raw item below; its reversal brings it back', async () => {
    const used = await watched('10', '5');
    const made = (await post('/api/inventory/items', { item_name: uniq('Sauce'), primary_item_type: 'WIP_SEMI_FINISHED', base_uom: f.kg.name, brand: 'House' })).id;
    const draft = await post('/api/inventory/productions', { mode: 'MANUAL', location_id: f.upper.id, outputs: [{ item_id: made, quantity: '6' }],
      lines: [{ item_id: used.id, quantity: '6' }] }, 201, 'Owner', key());
    await post(`/api/inventory/productions/${draft.id}/finalize`, { revision: draft.revision }, 200, 'Owner', key());
    expect([await state(used.id), (await events(used.id)).length]).toEqual([true, 1]);
    await post(`/api/inventory/productions/${draft.id}/reverse`, { reason: 'Wrong batch' }, 201, 'Owner', key());
    expect([await state(used.id), (await events(used.id)).length]).toEqual([false, 1]);
  });

  it('wastage', async () => {
    const item = await watched('10', '5');
    const entry = await post('/api/inventory/wastage', { kind: 'RAW', item_id: item.id, quantity: '6', reason: 'SPOILED' }, 201, 'Upper', key());
    expect([await state(item.id), await events(item.id)]).toEqual([false, []]); // waits for approval
    await post(`/api/inventory/wastage/${entry.id}/decision`, { decision: 'APPROVE' }, 200, 'Owner', key());
    expect([await state(item.id), (await events(item.id)).length]).toEqual([true, 1]);
  });

  it('a stock count', async () => {
    const item = await watched('10', '5');
    const count = await post('/api/inventory/counts', { location_id: f.upper.id, item_ids: [item.id] });
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: count.lines[0].id, counted_quantity: '4', note: 'Used and not written' }] }, 200);
    await post(`/api/inventory/counts/${count.id}/submit`, {}, 200);
    expect(await state(item.id)).toBe(false);
    // Mahir 4.7: a line with a difference needs a reason before the count is posted.
    const listed = (await h.ok('Owner', 'GET', '/api/inventory/counts/reasons', undefined, 200)).json() as { id: string; name: string }[];
    const reason = listed.find(r => r.name === 'Ginti ki ghalti')!.id;
    await post(`/api/inventory/counts/${count.id}/finalise`, { round: 1, reasons: [{ line_id: count.lines[0].id, reason_id: reason }] }, 200);
    expect([await state(item.id), (await events(item.id)).length]).toEqual([true, 1]);
  });

  it('a receipt brings it back, a purchase return crosses again', async () => {
    const item = await watched('4', '5');
    expect([await state(item.id), await events(item.id)]).toEqual([true, []]);
    const box = (await post('/api/inventory/uoms', { name: uniq('BOX'), unit_type: 'PACKAGING' })).id;
    const pack = (await post('/api/inventory/pack-variants', { item_id: item.id, brand_id: f.brand.id, pack_uom_id: box, conversion_factor: '1' })).id;
    const supplier = (await post('/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
    const today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const receipt = await post('/api/inventory/receipts', { supplier_id: supplier, location_id: f.upper.id, receipt_date: today,
      lines: [{ item_id: item.id, brand_id: f.brand.id, pack_variant_id: pack, pack_quantity: '3', rate: '100' }],
      bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' } });
    expect([await state(item.id), await events(item.id)]).toEqual([false, []]);
    await post('/api/inventory/purchase-returns', { receipt_id: receipt.id,
      lines: [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '3', reason: 'Damaged' }] }, 201, 'Owner', key());
    expect([await state(item.id), (await events(item.id)).length]).toEqual([true, 1]);
  });
});

describe('levels, import, switched off, no level', () => {
  it('set, changed, removed, set again: silent, the state right', async () => {
    const item = await raw();
    await opening(item.id, f.upper.id, '4');
    for (const [alert, below] of [['5', true], ['4', false], ['4.000001', true], [null, false], ['9', true]] as const) {
      await setAlert(item.id, f.upper.id, alert);
      expect(await state(item.id)).toBe(below);
    }
    // Below by the new level: a further fall is no crossing.
    await adjust(item.id, f.upper.id, '-1');
    expect(await events(item.id)).toEqual([]);
    // Goods on the way between the kitchen and its freezer count in the silent state too.
    const moving = await watched('10', '5');
    await sendGoods(f.upper.id, f.freezer.id, moving.id, '9');
    await setAlert(moving.id, f.upper.id, '8');
    expect(await state(moving.id)).toBe(false);
    // A kitchen without stock is below any alert above 0, silently.
    await setAlert(moving.id, f.lower.id, '1');
    expect([await state(moving.id, f.lower.id), await events(moving.id)]).toEqual([true, []]);
  });

  it('an import writes the state only; the next real fall after a recovery sends', async () => {
    const item = await watched('10', '5');
    const stock = new PgStockRepository(h.runtime);
    const owner = await h.contextOf(h.users.Owner!.id);
    await runInSharedTransaction(h.runtime, () => stock.createAdjustment({ item_id: item.id, location_id: f.upper.id, quantity_delta: '-8', reason: 'Import' }, owner));
    expect([await state(item.id), await events(item.id)]).toEqual([true, []]);
    // The live row is now older than the ledger; a movement at the freezer must not read it for the kitchen's own pair.
    await opening(item.id, f.freezer.id, '1');
    expect(await state(item.id)).toBe(true);
    await adjust(item.id, f.freezer.id, '4');
    expect([await state(item.id), await kitchenStock(item.id, f.upper.id)]).toEqual([false, '7.000000']);
    await adjust(item.id, f.freezer.id, '-4');
    expect((await events(item.id)).length).toBe(1);
  });

  it('kitchen or item switched off: state only; no level, or only reorder and max: nothing changes', async () => {
    const kitchen = (await post('/api/inventory/locations', { name: uniq('Closed'), location_type: 'KITCHEN' })).id as string;
    const item = await watched('10', '5', kitchen);
    await h.admin.query('UPDATE stock_location SET active = false WHERE id = $1', [kitchen]);
    // The API refuses a movement at an inactive kitchen: here it is switched off in the transaction of its last movement.
    const stock = async (delta: string) => {
      await h.admin.query('UPDATE stock_location SET active = true WHERE id = $1', [kitchen]);
      const owner = await h.contextOf(h.users.Owner!.id);
      await runInSharedTransaction(h.runtime, async client => {
        await new PgStockRepository(h.runtime).createAdjustment({ item_id: item.id, location_id: kitchen, quantity_delta: delta, reason: 'Late' }, owner);
        await client.query('UPDATE stock_location SET active = false WHERE id = $1', [kitchen]);
      }, { liveDataBulk: false });
    };
    await stock('-8');
    expect([await state(item.id, kitchen), await events(item.id)]).toEqual([true, []]);
    const off = await watched('10', '5');
    const owner = await h.contextOf(h.users.Owner!.id);
    // As the schema owner: the runtime role cannot switch an item off.
    await runInSharedTransaction(h.admin, async client => {
      await new PgStockRepository(h.admin).createAdjustment({ item_id: off.id, location_id: f.upper.id, quantity_delta: '-8', reason: 'Last' }, owner);
      await client.query('UPDATE item_master SET active = false WHERE id = $1', [off.id]);
    }, { liveDataBulk: false });
    expect([await state(off.id), await events(off.id)]).toEqual([true, []]);
    const plain = await raw();
    await opening(plain.id, f.upper.id, '10');
    await adjust(plain.id, f.upper.id, '-10');
    expect([await state(plain.id), await events(plain.id)]).toEqual([undefined, []]);
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${plain.id}`, { kitchen_levels: [{ location_id: f.upper.id, alert_qty: null, reorder_qty: '5', max_qty: '9' }] });
    await adjust(plain.id, f.upper.id, '7');
    await adjust(plain.id, f.upper.id, '-7');
    expect([await state(plain.id), await events(plain.id)]).toEqual([false, []]);
  });

  it('a store crossing gives the 4.1 message as before, also with a kitchen crossing in the same transaction (then two)', async () => {
    const item = await raw();
    await opening(item.id, f.store.id, '10');
    await opening(item.id, f.upper.id, '10');
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${item.id}`, { alert_qty: '5', kitchen_levels: [{ location_id: f.upper.id, alert_qty: '5', reorder_qty: null, max_qty: null }] });
    const stock = new PgStockRepository(h.runtime);
    const owner = await h.contextOf(h.users.Owner!.id);
    await runInSharedTransaction(h.runtime, async () => {
      for (const place of [f.store.id, f.upper.id]) await stock.createAdjustment({ item_id: item.id, location_id: place, quantity_delta: '-6', reason: 'Both' }, owner);
    }, { liveDataBulk: false });
    const [store, kitchen, ...rest] = await events(item.id);
    expect(rest).toEqual([]);
    expect(store!.dedupe_key).toMatch(new RegExp(`^low:${item.id}:\\d+$`));
    expect(store).toMatchObject({ location_id: f.store.id, actor_id: null });
    expect(store!.facts).toEqual({ item_id: item.id, item_code: item.item_code, item_name: item.item_name });
    expect(kitchen).toMatchObject({ location_id: f.upper.id, facts: { kitchen_id: f.upper.id } });
    await drain();
    const texts = (await h.admin.query(`SELECT DISTINCT title, link FROM notification WHERE entity_id = $1 ORDER BY title`, [item.id])).rows;
    expect(texts).toEqual([{ title: `Stock low: ${item.item_name}`, link: '/stock/reorder' },
      { title: `Stock low: ${item.item_name} at ${f.upper.name}`, link: `/stock/reports/low-stock?place=${f.upper.id}` }]);
  });
});

describe('who gets it (7)', () => {
  it('Owner and Manager; a Kitchen login with the code only for its own kitchen, in the list and on push; nobody without it or of another branch', async () => {
    for (const who of ['UpperAlert', 'PizzaAlert', 'Upper', 'Manager']) {
      await h.admin.query(
        `INSERT INTO push_subscription (id, user_id, session_id, endpoint, p256dh, auth_secret, lock_screen_ack_at)
         SELECT $1, user_id, id, $2, $3, $4, now() FROM user_session WHERE user_id = $5 LIMIT 1`,
        [randomUUID(), `https://push.stub.test/${randomUUID()}`, 'B'.repeat(87), 'A'.repeat(22), h.users[who]!.id]);
    }
    const item = await watched('10', '5');
    await adjust(item.id, f.upper.id, '-6');
    await drain();
    const names = async (sql: string) => (await h.admin.query(sql, [item.id])).rows.map(row => row.display_name as string).sort();
    expect(await names(`SELECT u.display_name FROM notification n JOIN app_user u ON u.id = n.recipient_user_id WHERE n.entity_id = $1`))
      .toEqual(['Manager Person', 'Owner Person', 'Owner2 Person', 'UpperAlert Person']);
    expect(await names(`SELECT u.display_name FROM push_delivery d JOIN notification n ON n.id = d.notification_id JOIN app_user u ON u.id = n.recipient_user_id
      WHERE n.entity_id = $1`)).toEqual(['Manager Person', 'UpperAlert Person']);
    const listed = async (who: string) => JSON.stringify((await h.ok(who, 'GET', '/api/notifications')).json()).includes(item.id)
      || JSON.stringify((await h.ok(who, 'GET', '/api/notifications')).json()).includes(item.item_code);
    expect(await Promise.all(['Manager', 'UpperAlert', 'PizzaAlert', 'Upper', 'FarManager'].map(listed))).toEqual([true, true, false, false, false]);
  });

  it('another branch: its kitchen has its own level and message; nothing changes here', async () => {
    const far = (await post('/api/inventory/locations', { name: uniq('Far kitchen'), location_type: 'KITCHEN' }, 201, 'FarManager')).id;
    const item = await post('/api/inventory/items', { item_name: uniq('Far'), primary_item_type: 'RAW_MATERIAL', base_uom: f.kg.name, brand: 'House' }, 201, 'FarManager');
    await post('/api/inventory/stock/opening', { item_id: item.id, location_id: far, quantity: '10' }, 201, 'FarManager');
    await setAlert(item.id, far, '5', 'FarManager');
    const here = (await h.admin.query(`SELECT item_id, location_id, below_alert FROM item_kitchen_level WHERE branch_id = 'branch-main' ORDER BY 1, 2`)).rows;
    await post('/api/inventory/stock/adjustments', { item_id: item.id, location_id: far, quantity_delta: '-6', reason: 'Used' }, 201, 'FarManager');
    expect((await h.admin.query(`SELECT item_id, location_id, below_alert FROM item_kitchen_level WHERE branch_id = 'branch-main' ORDER BY 1, 2`)).rows).toEqual(here);
    await drain();
    expect((await h.admin.query(`SELECT DISTINCT u.branch_id, u.display_name FROM notification n JOIN app_user u ON u.id = n.recipient_user_id WHERE n.entity_id = $1`, [item.id])).rows)
      .toEqual([{ branch_id: 'branch-two', display_name: 'FarManager Person' }]);
  });
});

describe('at the same moment', () => {
  it('two sales that together cross: one message; also one at the kitchen and one at its freezer', async () => {
    for (let round = 0; round < 6; round += 1) {
      const before = await cheeseAt(1, '0.8');
      const sales = [await order(), await order()];
      await Promise.all(sales.map(ready));
      expect([await state(f.cheese.id, f.pizzaLoc.id), (await events(f.cheese.id)).length]).toEqual([true, before + 1]);
    }
    for (let round = 0; round < 6; round += 1) {
      const item = await raw();
      await opening(item.id, f.upper.id, '5');
      await opening(item.id, f.freezer.id, '5');
      await setAlert(item.id, f.upper.id, '7');
      await Promise.all([adjust(item.id, f.upper.id, '-2'), adjust(item.id, f.freezer.id, '-2')]);
      expect([await state(item.id), (await events(item.id)).length]).toEqual([true, 1]);
    }
  });

  it('a level change racing a sale and a movement of the same item: the state is right at the end', async () => {
    for (let round = 0; round < 10; round += 1) {
      await cheeseAt(1, '0.5');
      const sale = await order();
      const alert = round % 2 === 0 ? '0.9' : '0.85';
      await Promise.all([ready(sale), setAlert(f.cheese.id, f.pizzaLoc.id, alert)]); // 0.85 left
      expect(await state(f.cheese.id, f.pizzaLoc.id)).toBe(round % 2 === 0);
      const item = await watched('10', '5');
      await Promise.all([adjust(item.id, f.upper.id, '-4'), setAlert(item.id, f.upper.id, round % 2 === 0 ? '7' : '3')]); // 6 left
      expect(await state(item.id)).toBe(round % 2 === 0);
    }
  });

  it('many movements at a kitchen, its freezer, transfers between them, sales and level edits together: no deadlock, every state right', async () => {
    const before = await deadlocks();
    await cheeseAt(50, '48');
    const items = [];
    for (let i = 0; i < 3; i += 1) {
      const item = await raw();
      await opening(item.id, f.upper.id, '100');
      await opening(item.id, f.freezer.id, '100');
      await setAlert(item.id, f.upper.id, '195');
      items.push(item.id);
    }
    const pizzaFreezer = (await post('/api/inventory/locations', { name: uniq('Pizza freezer'), location_type: 'FREEZER', parent_id: f.pizzaLoc.id })).id as string;
    await opening(f.cheese.id, pizzaFreezer, '10');
    const sales = [];
    for (let i = 0; i < 12; i += 1) sales.push(await order());
    const work: (() => Promise<unknown>)[] = sales.map(sale => () => ready(sale));
    for (let i = 0; i < 12; i += 1) {
      const [a, b] = [items[i % 3]!, items[(i + 1) % 3]!];
      work.push(() => adjust(a, f.upper.id, i % 2 === 0 ? '-3' : '3'), () => adjust(b, f.freezer.id, i % 2 === 0 ? '3' : '-3'),
        async () => receiveGoods(await sendGoods(f.upper.id, f.freezer.id, a, '1'), '1'),
        async () => receiveGoods(await sendGoods(f.freezer.id, f.upper.id, b, '1'), '0', 'Lost'),
        () => sendGoods(f.store.id, pizzaFreezer, f.cheese.id, '0.1').catch(() => adjust(f.cheese.id, pizzaFreezer, '0.1')),
        () => adjust(f.cheese.id, pizzaFreezer, '-0.2'),
        () => setAlert(a, f.upper.id, String(190 + i)));
    }
    const settled = await Promise.allSettled(work.map(run => run()));
    expect(settled.filter(result => result.status === 'rejected').map(result => String((result as PromiseRejectedResult).reason))).toEqual([]);
    expect(await deadlocks()).toBe(before);
    for (const item of [...items, f.cheese.id]) {
      const answer = (await h.ok('Owner', 'GET', `/api/inventory/items/${item}?kitchen_levels=true`)).json().kitchen_levels as Json[];
      for (const row of answer.filter(entry => entry.alert_qty !== null)) {
        expect(await state(item, row.location_id)).toBe(Number(row.stock ?? 0) < Number(row.alert_qty));
      }
    }
  }, 60_000);

  it('the stock read from data_change is the ledger sum (every pair written outside an import)', async () => {
    const rows = (await h.admin.query(
      `SELECT dc.entity_key, (dc.fields ->> 'quantity')::numeric = l.q AND (dc.fields ->> 'ledger_seq')::bigint = l.s AS same
       FROM data_change dc CROSS JOIN LATERAL (
         SELECT sum(sm.quantity_delta) AS q, max(sm.ledger_seq) AS s FROM stock_movement sm
         WHERE sm.item_id::text || ':' || sm.location_id::text = dc.entity_key) l
       WHERE dc.entity_type = 'STOCK_POSITION' AND NOT EXISTS (
         SELECT 1 FROM stock_movement i WHERE i.reason = 'Import' AND i.item_id::text || ':' || i.location_id::text = dc.entity_key)`)).rows;
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.filter(row => !row.same)).toEqual([]);
  });
});
