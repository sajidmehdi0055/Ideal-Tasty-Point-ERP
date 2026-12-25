import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, karachiClock } from '../../src/inventory/domain/stock-count.js';
import { PgVarianceRepository } from '../../src/inventory/persistence/pg-variance-repository.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * Mahir slice 6.6, Daily variance (docs/engineering/mahir-6.6-daily-variance-contract.md 3, 5) through the real routes on real PostgreSQL as
 * the runtime role: last count + in − out − waste − recipe = book at count on random movements and counts, the same difference, Rs and day
 * sums as Din ka hisaab, "Nahi gina", first / old / estimated / late counts, rights and scope, CSV. Ledger rows of the types that need whole
 * documents (sales, batches, transfers) are written with the history triggers off; every count goes through the count routes.
 */
const h = createHarness('mahir66');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const COUNTS = '/api/inventory/counts';
const DAY = '/api/inventory/reports/daily-variance';
const ITEM = '/api/inventory/reports/item-variance';
const today = () => karachiClock(new Date()).today;
let reason = ''; let otherReason = '';

const get = async (url: string, who = 'Owner'): Promise<Json> => (await h.ok(who, 'GET', url)).json();
const post = async (url: string, body: unknown, status = 201, who = 'Owner', headers = {}): Promise<Json> => (await h.ok(who, 'POST', url, body, status, headers)).json();
const place = async (name = 'Kitchen', type = 'KITCHEN') => (await post('/api/inventory/locations', { name: uniq(name), location_type: type })).id as string;
const item = async (name = 'Item', extra: Json = { default_price: '7.77' }) =>
  (await post('/api/inventory/items', { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: f.kg.name, brand: 'House', ...extra })) as Json & { id: string };
const opening = (id: string, location: string, quantity: string) => post('/api/inventory/stock/opening', { item_id: id, location_id: location, quantity });
/** Statements with the history triggers off (disposable test schema). */
async function raw(...statements: [string, unknown[]][]) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    for (const [sql, params] of statements) await client.query(sql, params);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
/** One ledger row; `at` = when (a SQL timestamptz text), default now. */
const move = (id: string, location: string, type: string, delta: string, at: string | null = null) => raw([
  `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at, ledger_seq)
   VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, clock_timestamp()), nextval('stock_movement_ledger_seq'))`,
  [randomUUID(), id, location, type, delta, type === 'ADJUSTMENT' ? 'Test change' : null, at]]);
const karachiAt = (day: string, time = '12:00:00') => `${day}T${time}+05:00`;
const setDay = (countId: string, day: string) => raw(['UPDATE stock_count SET business_date = $2::date WHERE id = $1', [countId, day]]);

const start = (location: string, ids: string[], type = 'SURPRISE') => post(COUNTS, { location_id: location, item_ids: ids, count_type: type });
const enter = (count: Json, quantities: Record<string, string>) => h.ok('Owner', 'PUT', `${COUNTS}/${count.id}/entries`, {
  entries: count.lines.filter((l: Json) => quantities[l.item_id] !== undefined).map((l: Json) => ({ line_id: l.id, counted_quantity: quantities[l.item_id] })) }, 200);
const submit = (count: Json) => post(`${COUNTS}/${count.id}/submit`, {}, 200);
async function finalise(count: Json, round = 1) {
  const lines = (await get(`${COUNTS}/${count.id}`)).lines.filter((l: Json) => Number(l.difference_quantity) !== 0);
  await post(`${COUNTS}/${count.id}/finalise`, { round, ...(lines.length > 0 ? { reasons: lines.map((l: Json) => ({ line_id: l.id, reason_id: reason })) } : {}) }, 200);
}
/** A whole count of the given quantities, posted (or left waiting). */
async function counted(location: string, quantities: Record<string, string>, options: { type?: string; day?: string; wait?: boolean } = {}): Promise<Json> {
  const count = await start(location, Object.keys(quantities), options.type);
  await enter(count, quantities);
  await submit(count);
  if (!options.wait) await finalise(count);
  if (options.day) await setDay(count.id, options.day);
  return count;
}
const dayReport = (query: string, who = 'Owner') => get(`${DAY}?${query}`, who);
const rowOf = (report: Json, id: string, countId?: string) => report.rows.find((r: Json) => r.item.id === id && (countId === undefined || r.count?.id === countId));
/** The figures of a row as numbers, in the order of the screen. */
const figures = (r: Json) => [r.opening, r.came_in, r.went_out, r.wasted, r.recipe, r.book, r.counted, r.difference].map(v => (v === null ? null : Number(v)));
const error = (response: { statusCode: number; json: () => Json }) => [response.statusCode, response.json().error];
const micro = (value: string) => { const [w = '0', d = ''] = value.replace('-', '').split('.'); const n = BigInt(w) * 1_000_000n + BigInt(d.padEnd(6, '0')); return value.startsWith('-') ? -n : n; };

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  const reasons = (await get(`${COUNTS}/reasons`)) as unknown as Json[];
  reason = reasons.find(r => r.name === 'Pata nahi chala')!.id;
  otherReason = reasons.find(r => r.name === 'Ginti ki ghalti')!.id;
  await h.addUser('OwnerB', 'OWNER', { branch: 'branch-b' });
  await h.addUser('ManagerNoCost', 'MANAGER', { overrides: [['item.cost.view', 'DENY']] });
  await h.addUser('ManagerNoFinalise', 'MANAGER', { overrides: [['count.finalise', 'DENY']] });
  await h.addUser('KitchenGranted', 'KITCHEN', { kitchen: f.upper.id, overrides: [['count.finalise', 'GRANT'], ['item.cost.view', 'GRANT']] });
}, 240_000);
afterAll(() => h.tearDown());

describe('from count to count (V-1, V-3, V-5, V-7; acceptance 1)', () => {
  const TYPES: [string, 'came_in' | 'went_out' | 'wasted' | 'recipe', 1 | -1][] = [
    ['RECEIPT', 'came_in', 1], ['TRANSFER_IN', 'came_in', 1], ['PRODUCTION_OUTPUT', 'came_in', 1], ['PRODUCTION_REVERSAL', 'came_in', -1], ['ADJUSTMENT', 'came_in', 1],
    ['PURCHASE_RETURN', 'went_out', -1], ['TRANSFER_OUT', 'went_out', -1], ['TRANSFER_RETURN', 'went_out', 1], ['TRANSFER_EXCESS_OUT', 'went_out', -1],
    ['PRODUCTION_INPUT', 'went_out', -1], ['PRODUCTION_INPUT_REVERSAL', 'went_out', 1], ['ADJUSTMENT', 'went_out', -1],
    ['WASTAGE', 'wasted', -1], ['SALE', 'recipe', -1], ['SALE', 'recipe', -1], ['SALE_REVERSAL', 'recipe', 1]];

  it('random movements and counts: the sum holds exactly, and the difference, Rs and day sums are Din ka hisaab’s', async () => {
    let seed = 20261225;
    const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    const text = (thousandths: number) => (thousandths / 1000).toFixed(3);
    const kitchen = await place();
    const items = [await item('Random'), await item('Random'), await item('Random', {})];
    interface Model { last: number | null; acc: Record<string, number>; stock: number }
    const zero = () => ({ came_in: 0, went_out: 0, wasted: 0, recipe: 0 }) as Record<string, number>;
    const model = new Map<string, Model>();
    for (const it of items) {
      await opening(it.id, kitchen, '900');
      model.set(it.id, { last: null, acc: { ...zero(), came_in: 900_000 }, stock: 900_000 });
    }
    const moveSome = async (most: number) => {
      for (let i = random(most + 1); i > 0; i -= 1) {
        const id = items[random(items.length)]!.id;
        const [type, column, sign] = TYPES[random(TYPES.length)]!;
        const quantity = 1 + random(9_999);
        await move(id, kitchen, type, text(sign * quantity));
        const m = model.get(id)!;
        m.acc[column]! += column === 'came_in' ? sign * quantity : -sign * quantity;
        m.stock += sign * quantity;
      }
    };
    const expected: { count: string; item: string; day: string; figures: (number | null)[]; first: boolean }[] = [];
    const ROUNDS = 26;
    for (let round = 0; round < ROUNDS; round += 1) {
      const day = addDays(today(), round - ROUNDS + 1);
      await moveSome(7);
      const daily = random(3) > 0;
      const some = random(4) === 0 ? items.slice(1) : items;
      const count = await start(kitchen, some.map(i => i.id), daily ? 'DAILY' : 'SURPRISE');
      const taken = new Map<string, { counted: number; acc: Record<string, number>; stock: number }>();
      const countSome = async (ids: string[]) => {
        const quantities: Record<string, string> = {};
        for (const id of ids) {
          const m = model.get(id)!;
          const amount = Math.max(m.stock + (random(3) === 0 ? 0 : random(4_001) - 2_000), 0);
          quantities[id] = text(amount);
          taken.set(id, { counted: amount, acc: { ...m.acc }, stock: m.stock });
        }
        await enter(count, quantities);
      };
      for (const it of some) { await moveSome(2); await countSome([it.id]); }
      if (random(6) === 0) {
        await post(`${COUNTS}/${count.id}/cancel`, { reason: 'Test' }, 200);
        await setDay(count.id, day);
        continue;
      }
      await submit(count);
      let countRound = 1;
      if (random(3) === 0) {
        // A recount of one line, after more movements.
        await moveSome(3);
        const again = count.lines[0];
        await post(`${COUNTS}/${count.id}/send-back`, { reason: 'Dobara', line_ids: [again.id] }, 200);
        await countSome([again.item_id]);
        await submit(count);
        countRound = 2;
      }
      await moveSome(4); // Between counting and posting: belongs to the next period.
      if (round < ROUNDS - 1) await finalise(count, countRound); // The last one stays waiting (an estimate).
      await setDay(count.id, day);
      for (const [id, t] of taken) {
        const m = model.get(id)!;
        expected.push({ count: count.id, item: id, day, first: m.last === null, figures: [m.last ?? 0, t.acc.came_in!, t.acc.went_out!, t.acc.wasted!, t.acc.recipe!,
          t.stock, t.counted, t.counted - t.stock].map(v => v / 1000) });
        if (round < ROUNDS - 1) {
          for (const column of Object.keys(m.acc)) m.acc[column]! -= t.acc[column]!;
          m.last = t.counted;
          m.stock += t.counted - t.stock;
        }
      }
    }
    expect(expected.length).toBeGreaterThan(45);
    const stored = new Map((await h.admin.query(`SELECT l.stock_count_id || ':' || l.item_id AS k, l.book_at_count::text AS book, r.difference_quantity::text AS diff,
      r.difference_value::text AS value FROM stock_count_line l LEFT JOIN stock_count_result r ON r.stock_count_line_id = l.id`)).rows.map(r => [r.k, r]));
    const byItem = new Map<string, Json[]>();
    for (const day of new Set(expected.map(e => e.day))) {
      const report = await dayReport(`day=${day}&location_id=${kitchen}`);
      const rows = report.rows.filter((r: Json) => r.status === 'COUNTED');
      expect(rows).toHaveLength(expected.filter(e => e.day === day).length);
      for (const e of expected.filter(x => x.day === day)) {
        const row = rowOf(report, e.item, e.count);
        expect([figures(row), row.first_count], `${e.day} ${e.item}`).toEqual([e.figures, e.first]);
        const line = stored.get(`${e.count}:${e.item}`)!;
        // The contract's sum, exact; and the stored difference and Rs.
        expect(micro(row.opening) + micro(row.came_in) - micro(row.went_out) - micro(row.wasted) - micro(row.recipe)).toBe(micro(line.book));
        expect(row.book).toBe(line.book);
        expect(micro(row.used)).toBe(micro(row.recipe) - micro(row.difference));
        if (line.diff !== null) expect([row.difference, row.difference_value, row.estimated]).toEqual([line.diff, line.value, false]);
        byItem.set(e.item, [...(byItem.get(e.item) ?? []), row]);
      }
      const day47 = (await get(`${COUNTS}/day?date_from=${day}&date_to=${day}&location_id=${kitchen}`)).totals;
      expect([report.totals.short_value, report.totals.over_value, report.totals.net_value, report.totals.estimated_included])
        .toEqual([day47.short_value, day47.over_value, day47.net_value, day47.estimated_included]);
      expect(report.totals.short_rows + report.totals.over_rows).toBe(day47.difference_lines);
    }
    // One item over the days: the same rows, their sums, and first opening .. last count follow each other.
    for (const [id, rows] of byItem) {
      const report = await get(`${ITEM}?item_id=${id}&location_id=${kitchen}&date_from=${addDays(today(), -30)}&date_to=${today()}`);
      expect(report.rows).toEqual(rows);
      const t = report.totals;
      for (const column of ['came_in', 'went_out', 'wasted', 'recipe', 'used', 'difference']) {
        expect(micro(t[column]), column).toBe(rows.reduce((sum, r) => sum + micro(r[column]), 0n));
      }
      expect([t.opening, t.counted]).toEqual([rows[0]!.opening, rows.at(-1)!.counted]);
      expect(micro(t.opening) + micro(t.came_in) - micro(t.went_out) - micro(t.wasted) - micro(t.counted)).toBe(micro(t.used));
    }
  }, 240_000);

  it('a surprise count between two daily ones ends the period; two counts with nothing moved between; an adjustment document; a take-back; a batch and its reversal', async () => {
    const kitchen = await place();
    const cheese = await item('Cheese', { default_price: '100' });
    await opening(cheese.id, kitchen, '10');
    const first = await counted(kitchen, { [cheese.id]: '10' }, { type: 'DAILY', day: addDays(today(), -2) });
    await move(cheese.id, kitchen, 'SALE', '-3');
    await move(cheese.id, kitchen, 'SALE_REVERSAL', '1');
    const surprise = await counted(kitchen, { [cheese.id]: '7' }, { day: addDays(today(), -1) });
    // Nothing moves (and no correction, when it is right) between these two: still from the surprise count.
    const right = await counted(kitchen, { [cheese.id]: '7' }, { day: addDays(today(), -1) });
    const again = await counted(kitchen, { [cheese.id]: '7' }, { day: addDays(today(), -1) });
    await move(cheese.id, kitchen, 'PRODUCTION_INPUT', '-2');
    await move(cheese.id, kitchen, 'PRODUCTION_INPUT_REVERSAL', '2');
    const reasons = (await get('/api/inventory/stock-adjustments/reasons')) as unknown as Json[];
    await post('/api/inventory/stock-adjustments', { location_id: kitchen, lines: [{ item_id: cheese.id, direction: 'DOWN', quantity: '1.5',
      reason_id: reasons.find(r => r.name === 'Ginti mein kam nikla')!.id }] }, 201, 'Owner', key());
    const last = await counted(kitchen, { [cheese.id]: '5' }, { type: 'DAILY' });
    const report = await get(`${ITEM}?item_id=${cheese.id}&location_id=${kitchen}&date_from=${addDays(today(), -2)}&date_to=${today()}`);
    expect(report.rows.map((r: Json) => [r.count.id, r.count.type, ...figures(r)])).toEqual([
      [first.id, 'DAILY', 0, 10, 0, 0, 0, 10, 10, 0],
      [surprise.id, 'SURPRISE', 10, 0, 0, 0, 2, 8, 7, -1],
      [right.id, 'SURPRISE', 7, 0, 0, 0, 0, 7, 7, 0],
      [again.id, 'SURPRISE', 7, 0, 0, 0, 0, 7, 7, 0],
      [last.id, 'DAILY', 7, 0, 1.5, 0, 0, 5.5, 5, -0.5]]);
    expect(report.rows.map((r: Json) => [r.used, r.difference_pct, r.difference_value, r.reason, r.last_day])).toEqual([
      ['0.000000', null, '0.00', null, null], ['3.000000', '50.0', '-100.00', 'Pata nahi chala', addDays(today(), -2)],
      ['0.000000', null, '0.00', null, addDays(today(), -1)], ['0.000000', null, '0.00', null, addDays(today(), -1)],
      ['0.500000', null, '-50.00', 'Pata nahi chala', addDays(today(), -1)]]);
    expect(report.totals).toMatchObject({ came_in: '10.000000', went_out: '1.500000', recipe: '2.000000', used: '3.500000', difference: '-1.500000', difference_pct: '75.0',
      net_value: '-150.00', opening: '0.000000', counted: '5.000000' });
    expect(report.left_out).toBe(0);
    // V-11: only the daily ones: the last still starts at the surprise count, so opening and last count are not summed up.
    const daily = await get(`${ITEM}?item_id=${cheese.id}&location_id=${kitchen}&date_from=${addDays(today(), -2)}&date_to=${today()}&count_type=DAILY`);
    expect(daily.rows).toEqual([report.rows[0], report.rows[4]]);
    expect([daily.left_out, daily.totals.opening, daily.totals.counted, daily.totals.net_value]).toEqual([3, null, null, '-50.00']);
    const none = await get(`${ITEM}?item_id=${f.oil.id}&location_id=${kitchen}&date_from=${today()}&date_to=${today()}`);
    expect(none).toMatchObject({ item: { id: f.oil.id }, place: { id: kitchen }, rows: [], left_out: 0, totals: { net_value: '0.00', used: '0.000000', difference_pct: null, opening: null } });
  }, 60_000);
});

describe('first, old, waiting and late counts (V-2, V-4, V-6; acceptance 2)', () => {
  it('first count: the system stock at 00:00 of the count’s day; yesterday’s count entered today starts at yesterday 00:00', async () => {
    const [kitchen, late] = [await place(), await place()];
    const rice = await item('Rice');
    for (const where of [kitchen, late]) {
      await move(rice.id, where, 'OPENING', '20', karachiAt(addDays(today(), -3)));
      await move(rice.id, where, 'SALE', '-2', karachiAt(addDays(today(), -2), '23:59:59'));
      await move(rice.id, where, 'SALE', '-3', karachiAt(addDays(today(), -1), '00:00:00'));
      await move(rice.id, where, 'WASTAGE', '-1');
    }
    await counted(kitchen, { [rice.id]: '14' }, { type: 'DAILY' });
    await counted(late, { [rice.id]: '13' }, { type: 'DAILY', day: addDays(today(), -1) });
    const row = rowOf(await dayReport(`day=${today()}&location_id=${kitchen}`), rice.id);
    expect([figures(row), row.first_count, row.last_counted_at, row.difference_pct]).toEqual([[15, 0, 0, 1, 0, 14, 14, 0], true, null, null]);
    const lateRow = rowOf(await dayReport(`day=${addDays(today(), -1)}&location_id=${late}`), rice.id);
    expect([figures(lateRow), lateRow.first_count, lateRow.day, lateRow.difference_pct]).toEqual([[18, 0, 0, 1, 3, 14, 13, -1], true, addDays(today(), -1), '33.3']);
    expect((await dayReport(`day=${today()}&location_id=${late}`)).rows.every((r: Json) => r.status === 'NOT_COUNTED')).toBe(true);
  });

  it('a waiting count is an estimate at today’s cost; no cost = no Rs, counted apart; an old count has no kind, Rs or reason, on its creation day', async () => {
    const kitchen = await place();
    const [priced, free] = [await item('Priced', { default_price: '12.35' }), await item('Free', {})];
    await opening(priced.id, kitchen, '10');
    await opening(free.id, kitchen, '10');
    const waiting = await counted(kitchen, { [priced.id]: '8.5', [free.id]: '11' }, { wait: true });
    await h.ok('Owner', 'PUT', `${COUNTS}/${waiting.id}/reasons`, { lines: [{ line_id: waiting.lines.find((l: Json) => l.item_id === priced.id).id, reason_id: otherReason }] }, 200);
    const report = await dayReport(`day=${today()}&location_id=${kitchen}&count_type=SURPRISE`);
    expect(report.rows.map((r: Json) => [r.item.id, r.difference, r.difference_value, r.estimated, r.reason, r.count.status])).toEqual([
      [priced.id, '-1.500000', '-18.53', true, 'Ginti ki ghalti', 'SUBMITTED'], [free.id, '1.000000', null, true, null, 'SUBMITTED']]);
    expect(report.totals).toEqual({ short_value: '-18.53', over_value: '0.00', net_value: '-18.53', short_rows: 1, over_rows: 1, no_cost_rows: 1, estimated_included: true });
    // Never counted before → posted → an old one (as before 4.7): created yesterday, no kind, no Rs, no reason.
    await finalise(waiting);
    await raw([`UPDATE stock_count SET count_type = NULL, business_date = NULL, created_at = $2::timestamptz WHERE id = $1`, [waiting.id, karachiAt(addDays(today(), -1), '00:30:00')]],
      [`UPDATE stock_count_result SET reason_id = NULL, reason_note = NULL, unit_cost = NULL, cost_source = NULL, difference_value = NULL
        WHERE stock_count_line_id IN (SELECT id FROM stock_count_line WHERE stock_count_id = $1)`, [waiting.id]]);
    const old = await dayReport(`day=${addDays(today(), -1)}&location_id=${kitchen}`);
    const row = rowOf(old, priced.id, waiting.id);
    expect(row).toMatchObject({ count: { type: null, status: 'FINALISED' }, difference: '-1.500000', difference_value: null, reason: null, estimated: false });
    expect(old.totals).toMatchObject({ net_value: '0.00', short_rows: 1, over_rows: 1, no_cost_rows: 2 });
    for (const type of ['DAILY', 'SURPRISE']) {
      expect((await dayReport(`day=${addDays(today(), -1)}&location_id=${kitchen}&count_type=${type}`)).rows.filter((r: Json) => r.count)).toEqual([]);
    }
  });

  it('the estimate uses the average cost, not the default price', async () => {
    const kitchen = await place();
    const rice = await item('Rice', { default_price: '10' });
    await opening(rice.id, kitchen, '10');
    await raw(['INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id) VALUES ($1, $2, 25, $3)', [rice.id, 'branch-main', randomUUID()]]);
    await counted(kitchen, { [rice.id]: '8' }, { wait: true });
    expect(rowOf(await dayReport(`day=${today()}&location_id=${kitchen}&count_type=SURPRISE`), rice.id)).toMatchObject({ estimated: true, difference_value: '-50.00' });
  });

  it('COUNTING and CANCELLED counts are not shown; a count with a take-back larger than the sales has no %', async () => {
    const kitchen = await place();
    const soda = await item('Soda');
    await opening(soda.id, kitchen, '10');
    await counted(kitchen, { [soda.id]: '10' });
    await move(soda.id, kitchen, 'SALE_REVERSAL', '2');
    const open = await start(kitchen, [soda.id]);
    await enter(open, { [soda.id]: '11' });
    const shown = async () => (await dayReport(`day=${today()}&location_id=${kitchen}&count_type=SURPRISE`)).rows;
    expect(await shown()).toHaveLength(1);
    await submit(open);
    const waiting = (await shown()).find((r: Json) => r.count.id === open.id);
    expect([figures(waiting), waiting.difference_pct, waiting.used]).toEqual([[10, 0, 0, 0, -2, 12, 11, -1], null, '-1.000000']);
    await post(`${COUNTS}/${open.id}/cancel`, { reason: 'Test' }, 200);
    expect(await shown()).toHaveLength(1);
  });
});

describe('"Nahi gina", filters and order (V-8, V-9; acceptance 2)', () => {
  it('with a daily list: its active items without a line in the daily count; figures up to the end of the day; never in the totals', async () => {
    const kitchen = await place();
    const [a, b, c, off] = [await item('A tomato'), await item('B onion'), await item('C garlic'), await item('D off')];
    const yesterday = addDays(today(), -1);
    for (const it of [a, b, c, off]) await move(it.id, kitchen, 'OPENING', '50', karachiAt(addDays(today(), -9)));
    await h.ok('Owner', 'PUT', `${COUNTS}/daily-list`, { location_id: kitchen, add: [a.id, b.id, off.id] }, 200);
    await raw(['UPDATE item_master SET active = false WHERE id = $1', [off.id]]);
    // On the list, first stock here today at 00:00: it cannot be counted before that, so it shows from today on; one never stocked here, never.
    const [later, never] = [await item('E later'), await item('F never')];
    await h.ok('Owner', 'PUT', `${COUNTS}/daily-list`, { location_id: kitchen, add: [later.id, never.id] }, 200);
    await move(later.id, kitchen, 'RECEIPT', '3', karachiAt(today(), '00:00:00'));
    const before = await counted(kitchen, { [b.id]: '40' });
    // As if it was counted and posted three days ago at noon (its correction with it).
    await raw([`UPDATE stock_count_line SET counted_at = $2::timestamptz WHERE stock_count_id = $1`, [before.id, karachiAt(addDays(today(), -3))]],
      [`UPDATE stock_movement SET created_at = $2::timestamptz WHERE reason = 'Stock count ' || (SELECT count_number FROM stock_count WHERE id = $1)`, [before.id, karachiAt(addDays(today(), -3))]]);
    await setDay(before.id, addDays(today(), -3));
    await move(b.id, kitchen, 'SALE', '-4', karachiAt(addDays(today(), -2)));
    await move(b.id, kitchen, 'WASTAGE', '-1', karachiAt(yesterday, '23:59:59'));
    await move(b.id, kitchen, 'SALE', '-5', karachiAt(today(), '00:00:00'));
    await move(c.id, kitchen, 'SALE', '-5', karachiAt(yesterday)); // Not on the list.
    await counted(kitchen, { [a.id]: '49' }, { type: 'DAILY', day: yesterday });
    const report = await dayReport(`day=${yesterday}&location_id=${kitchen}`);
    expect(report.rows.map((r: Json) => [r.item.id, r.status])).toEqual([[a.id, 'COUNTED'], [b.id, 'NOT_COUNTED']]);
    expect(report.rows[1]).toMatchObject({ count: null, counted: null, difference: null, difference_pct: null, difference_value: null, used: null, reason: null, first_count: false,
      last_day: addDays(today(), -3), place: { id: kitchen } });
    expect(figures(report.rows[1])).toEqual([40, 0, 0, 1, 4, 35, null, null]);
    expect([report.not_counted, report.totals.short_rows, report.totals.net_value]).toEqual([1, 1, '-7.77']);
    // An item never counted: from the system stock at 00:00. Today nothing is counted yet, so the whole list shows.
    const now = await dayReport(`day=${today()}&location_id=${kitchen}&count_type=DAILY`);
    expect(now.rows.map((r: Json) => [r.item.id, ...figures(r).slice(0, 6)])).toEqual([[a.id, 49, 0, 0, 0, 0, 49], [b.id, 40, 0, 0, 1, 9, 30], [later.id, 0, 3, 0, 0, 0, 3]]);
    const early = rowOf(await dayReport(`day=${addDays(today(), -4)}&location_id=${kitchen}`), b.id);
    expect([figures(early).slice(0, 6), early.first_count]).toEqual([[50, 0, 0, 0, 0, 50], true]);
    // Not asked for with surprise counts; an item counted only by a surprise count is still not counted by the daily one.
    expect(await dayReport(`day=${yesterday}&location_id=${kitchen}&count_type=SURPRISE`)).toMatchObject({ rows: [], not_counted: 0 });
    expect(rowOf(await dayReport(`day=${addDays(today(), -3)}&location_id=${kitchen}&show=NOT_COUNTED`), b.id)).toBeDefined();
  });

  it('the last count is a posted one: a waiting surprise count is not, also not for a "Nahi gina" row; one item at two places is one item on the card', async () => {
    const [kitchen, other] = [await place(), await place()];
    const rice = await item('Rice');
    for (const where of [kitchen, other]) await opening(rice.id, where, '10');
    const posted = await counted(kitchen, { [rice.id]: '9' });
    await move(rice.id, kitchen, 'SALE', '-2');
    await counted(kitchen, { [rice.id]: '4' }, { wait: true });
    await move(rice.id, kitchen, 'SALE', '-1');
    const report = await dayReport(`day=${today()}&count_type=DAILY&search=${encodeURIComponent(rice.item_name)}`);
    expect([report.rows.length, report.not_counted]).toEqual([2, 1]);
    const row = report.rows.find((r: Json) => r.place.id === kitchen);
    const at = (await h.admin.query('SELECT counted_at FROM stock_count_line WHERE stock_count_id = $1', [posted.id])).rows[0].counted_at as Date;
    expect([row.status, row.last_counted_at, ...figures(row).slice(0, 6)]).toEqual(['NOT_COUNTED', at.toISOString(), 9, 0, 0, 0, 3, 6]);
  });

  it('without a list: the items that moved there that day (a count’s own correction is not a movement); an inactive place is left out', async () => {
    const [kitchen, closed] = [await place(), await place()];
    const [moved, still] = [await item('Moved'), await item('Still')];
    for (const where of [kitchen, closed]) {
      await move(still.id, where, 'OPENING', '5', karachiAt(addDays(today(), -2)));
      await move(moved.id, where, 'RECEIPT', '8', karachiAt(today(), '00:00:00'));
    }
    await counted(kitchen, { [still.id]: '4' }); // Posts a correction today.
    await raw(['UPDATE stock_location SET active = false WHERE id = $1', [closed]]);
    const report = await dayReport(`day=${today()}&count_type=DAILY`);
    expect(report.rows.filter((r: Json) => [kitchen, closed].includes(r.place.id)).map((r: Json) => [r.item.id, r.place.id, ...figures(r).slice(0, 6), r.first_count]))
      .toEqual([[moved.id, kitchen, 0, 8, 0, 0, 0, 8, true]]);
    expect((await dayReport(`day=${addDays(today(), -1)}&location_id=${kitchen}`)).rows).toEqual([]);
  });

  it('losses, over (largest first), without Rs, no difference, "Nahi gina", then the name (also in the CSV); each choice of show and the item filters; the card counts whatever is shown', async () => {
    const kitchen = await place();
    const category = (await post('/api/inventory/item-categories', { name: uniq('Cat') })).id as string;
    const names = ['Big loss', 'Small loss', 'Right', 'Over', 'No cost', 'Not counted', 'Big over', 'A right', 'B right no cost'];
    const made = await Promise.all(names.map((name, i) => item(name, name.toLowerCase().endsWith('no cost') ? {} : { default_price: '10', ...(i < 2 ? { category_id: category } : {}) })));
    for (const it of made) await opening(it.id, kitchen, '100');
    await counted(kitchen, Object.fromEntries(['90', '99', '100', '102', '95', null, '107', '100', '100'].flatMap((q, i) => (q === null ? [] : [[made[i]!.id, q]]))), { type: 'DAILY' });
    const shown = async (query: string) => {
      const report = await dayReport(`day=${today()}&location_id=${kitchen}${query}`);
      expect(report.not_counted).toBe(query.includes('category') || query.includes('search') ? 0 : 1);
      return [report.rows.map((r: Json) => names[made.findIndex(m => m.id === r.item.id)]), report.totals.net_value];
    };
    const all = ['Big loss', 'Small loss', 'Big over', 'Over', 'No cost', 'A right', 'B right no cost', 'Right', 'Not counted'];
    expect(await shown('')).toEqual([all, '-20.00']);
    const file = (await h.ok('Owner', 'GET', `${DAY}/export.csv?day=${today()}&location_id=${kitchen}`)).body.trim().split('\r\n').slice(1);
    expect(file.map(line => names[made.findIndex(m => line.includes(m.item_code))])).toEqual(all);
    expect(await shown('&show=DIFFERENCE')).toEqual([['Big loss', 'Small loss', 'Big over', 'Over', 'No cost'], '-20.00']);
    expect(await shown('&show=SHORT')).toEqual([['Big loss', 'Small loss', 'No cost'], '-110.00']);
    expect(await shown('&show=OVER')).toEqual([['Big over', 'Over'], '90.00']);
    expect(await shown('&show=NOT_COUNTED')).toEqual([['Not counted'], '0.00']);
    expect(await shown(`&category_id=${category}`)).toEqual([['Big loss', 'Small loss'], '-110.00']);
    expect(await shown(`&search=${encodeURIComponent('BIG LO')}`)).toEqual([['Big loss'], '-100.00']);
    expect(await shown('&search=%25')).toEqual([[], '0.00']);
  });
});

describe('rights, scope and files (V-10; acceptance 3, 4)', () => {
  it('401 without a login; 403 for each missing right, Kitchen and Store Keeper; other branch 404; bad queries 400', async () => {
    const range = `item_id=${f.oil.id}&location_id=${f.store.id}&date_from=${today()}&date_to=${today()}`;
    const urls = [`${DAY}?day=${today()}`, `${DAY}/export.csv?day=${today()}`, `${ITEM}?${range}`, `${ITEM}/export.csv?${range}`];
    for (const url of urls) {
      expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      for (const who of ['ManagerNoCost', 'ManagerNoFinalise', 'Upper', 'Keeper']) expect([who, ...error(await h.call(who, 'GET', url))]).toEqual([who, 403, 'FORBIDDEN']);
      for (const who of ['Owner', 'Manager']) expect((await h.call(who, 'GET', url)).statusCode).toBe(200);
    }
    expect(error(await h.call('OwnerB', 'GET', `${DAY}?day=${today()}&location_id=${f.store.id}`))).toEqual([404, 'LOCATION_NOT_FOUND']);
    expect(error(await h.call('OwnerB', 'GET', `${ITEM}?${range}`))).toEqual([404, 'LOCATION_NOT_FOUND']);
    const placeB = (await post('/api/inventory/locations', { name: uniq('B'), location_type: 'STORE' }, 201, 'OwnerB')).id;
    expect(error(await h.call('OwnerB', 'GET', `${ITEM}?${range.replace(f.store.id, placeB)}`))).toEqual([404, 'ITEM_NOT_FOUND']);
    expect(await dayReport(`day=${today()}`, 'OwnerB')).toMatchObject({ rows: [], not_counted: 0 });
    for (const bad of [DAY, `${DAY}?day=${addDays(today(), 1)}`, `${DAY}?day=${today()}&branch_id=x`, `${ITEM}?${range}&show=SHORT`]) {
      expect(error(await h.call('Owner', 'GET', bad))).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(error(await h.call('Owner', 'GET', `${ITEM}?${range.replace(/date_from=[^&]+/, `date_from=${addDays(today(), -31)}`)}`))).toEqual([400, 'RANGE_TOO_LONG']);
    // A Kitchen login cannot be given count.finalise; the read is limited to its own places all the same.
    expect(error(await h.call('KitchenGranted', 'GET', `${DAY}?day=${today()}`))).toEqual([403, 'FORBIDDEN']);
    await opening(f.oil.id, f.upper.id, '5');
    await opening(f.oil.id, f.lower.id, '5');
    const auth = await h.contextOf(h.users.KitchenGranted!.id);
    const repository = new PgVarianceRepository(h.runtime);
    const own = await repository.daily({ day: today() }, 100, auth);
    expect(new Set(own.rows.map(r => r.place.id))).toEqual(new Set([f.upper.id]));
    await expect(repository.daily({ day: today(), location_id: f.lower.id }, 100, auth)).rejects.toMatchObject({ status: 404, code: 'LOCATION_NOT_FOUND' });
    // One row more than the limit is read, so the service can refuse (STOCK_REPORT_TOO_LARGE).
    expect((await repository.daily({ day: today() }, 1, await h.contextOf(h.users.Owner!.id))).rows).toHaveLength(2);
  });

  it('CSV: every filtered row, guarded text, plain numbers', async () => {
    const kitchen = await place();
    const [bad, good] = [await item('=1+1'), await item('Good')];
    await opening(bad.id, kitchen, '10');
    await opening(good.id, kitchen, '10');
    await counted(kitchen, { [bad.id]: '9' }, { type: 'DAILY' });
    const response = await h.ok('Owner', 'GET', `${DAY}/export.csv?day=${today()}&location_id=${kitchen}`);
    expect(response.headers['content-disposition']).toContain(`daily-variance-${today()}.csv`);
    const lines = response.body.replace('\ufeff', '').trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^day,item_code,item_name,.*,difference_rs,estimated,reason$/);
    expect(lines[1]).toContain(`,'${bad.item_name},`);
    expect(lines[1]).toMatch(/,COUNTED,CNT-\d+,DAILY,,\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,yes,0\.000000,10\.000000,0\.000000,0\.000000,0\.000000,1\.000000,10\.000000,9\.000000,-1\.000000,,-7\.77,no,Pata nahi chala$/);
    expect(lines[2]).toMatch(/,NOT_COUNTED,,,,,yes,0\.000000,10\.000000,0\.000000,0\.000000,0\.000000,,10\.000000,,,,,no,$/);
    const itemFile = await h.ok('Owner', 'GET', `${ITEM}/export.csv?item_id=${bad.id}&location_id=${kitchen}&date_from=${today()}&date_to=${today()}`);
    expect(itemFile.body.replace('\ufeff', '').trim().split('\r\n')).toEqual([lines[0], lines[1]]);
  });
});
