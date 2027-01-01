import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown } from './helpers/migrate-cli.js';
import { B, purchaseBooks, type Json } from './helpers/purchase-books.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { uniq } from './helpers/pos2-harness.js';

/**
 * Opening stock written after the books began (docs/engineering/late-opening-stock-contract.md, T-1 to T-7; bug 53) on real PostgreSQL,
 * through the API as the runtime role. Books over the last three months, whatever today is: the stock of the repro with reopenings and
 * attacks; every case of the rate; a receipt of a later month and a changed default price; a month closed wrong by the schema before.
 */
const MIGRATION = '202612310960_accounts_late_opening_stock';
const connectionString = process.env.TEST_DATABASE_URL!;
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
const firstOf = (date: string) => `${date.slice(0, 8)}01`;
const before = (month: string) => firstOf(addDays(month, -1));
const M3 = before(firstOf(today));
const M2 = before(M3);
const M1 = before(M2);
const day = (month: string, n: number) => addDays(month, n - 1);
const last = (month: string) => addDays(firstOf(addDays(month, 31)), -1);

function books(prefix: string) {
  const k = purchaseBooks(prefix);
  const { w, post, get, rows } = k;
  const items: Record<string, Json> = {};
  async function start(): Promise<void> {
    await k.world(M1);
    // A financial year that begins among these months or after them (July).
    for (;;) {
      const end = (await get('/api/accounts/years')).years.map((y: Json) => y.end_date).sort().at(-1) as string;
      if (end >= today) break;
      await post('/api/accounts/years', { start_date: addDays(end, 1) });
    }
  }
  /** An item that can be bought, by its short name. */
  async function item(name: string, price: string | null): Promise<Json> {
    const made = await post('/api/inventory/items', { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', ...(price === null ? {} : { default_price: price }) });
    const brand = await post('/api/inventory/brands', { name: uniq('Brand') });
    const pack = await post('/api/inventory/pack-variants', { item_id: made.id, brand_id: brand.id, pack_uom_id: 'a0000000-0000-4000-8000-000000000009', conversion_factor: '1' });
    return (items[name] = { id: made.id, name: made.item_name, line: { item_id: made.id, brand_id: brand.id, pack_variant_id: pack.id } });
  }
  const typed = (name: string, quantity: string, place = w.store, who = 'Owner') => post('/api/inventory/stock/opening', { item_id: items[name]!.id, location_id: place, quantity }, 201, who);
  /** The harness buys and adjusts "the" item of its world: for one call it is this one. */
  async function as<T>(name: string, work: () => Promise<T>): Promise<T> {
    const [line, id] = [w.line, w.item];
    [w.line, w.item] = [items[name]!.line, items[name]!.id];
    try { return await work(); } finally { [w.line, w.item] = [line, id]; }
  }
  const buy = (name: string, date: string, packs: string, rate: string) => as(name, () => k.bill(date, packs, rate));
  const used = (name: string, quantity: string) => as(name, () => k.adjust(quantity));
  const price = (name: string, value: string) => k.asOwner(q => q('UPDATE item_master SET default_price = $2 WHERE id = $1', [items[name]!.id, value]));
  const preview = async (month: string, who = 'Owner') => get(`/api/accounts/months/${await k.monthId(month)}/close-preview`, who);
  const close = async (month: string, who = 'Owner') => {
    const answer = await k.close(month, who, (await preview(month)).uncounted.map((x: Json) => x.location_id));
    expect([answer.status, answer.error]).toEqual([200, undefined]);
    return (await k.monthOf(month)).close as Json;
  };
  const reopen = async (month: string) => post(`/api/accounts/months/${await k.monthId(month)}/reopen`, { reason: 'Shuru ka stock' }, 200);
  const checks = (month: string) => get(`/api/accounts/checks?month=${month.slice(0, 7)}`);
  const stepLines = async (month: string, step: number) => k.flat(await k.lines(await k.monthId(month), `COUNT_${step}`));
  /** What the last close of the month took: name: [quantity, rate, value]. */
  async function taken(month: string): Promise<Record<string, [number, number | null, number | null]>> {
    const list = (await rows('SELECT late_items FROM acc_month_close WHERE month_id = $1 ORDER BY close_no DESC LIMIT 1', [await k.monthId(month)]))[0]!.late_items as Json[];
    const names = new Map(Object.entries(items).map(([name, x]) => [x.id, name]));
    return Object.fromEntries(list.map(x => [names.get(x.item_id)!, [Number(x.quantity), x.rate && Number(x.rate), x.value && Number(x.value)]]));
  }
  /** The ledger's stock at the end of the month is its closing stock, and nothing differs. */
  async function right(month: string): Promise<void> {
    const answer = await checks(month);
    expect(answer).toMatchObject({ all_equal: true, differences: 0, closing_stock: { difference: '0.00' }, unbooked_opening: [] });
  }
  return { ...k, items, start, item, typed, buy, used, price, preview, close, reopen, checks, stepLines, taken, right };
}

describe('the repro, reopenings, and who may not', () => {
  const k = books('late53a');
  const { w, on, rows } = k;
  beforeAll(async () => {
    await k.start();
    await on(M1, () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
    await k.item('Oil', '500');
  }, 180_000);
  afterAll(() => k.h.tearDown());

  it('T-1: bought 1,000, opening stock 20 x 500 typed on the 20th: food 0, the goods are the Owner\'s capital', async () => {
    await on(day(M1, 5), () => k.bill(day(M1, 5), '10', '100'));
    await on(day(M1, 20), () => k.typed('Oil', '20'));
    await k.runNow();
    const capital = await k.balance('3010');
    const figures = { opening_stock: '0.00', purchases: '1000.00', late_opening: '10000.00', closing_stock: '11000.00', food_used: '0.00', other_used: '0.00', food_cost: '0.00' };
    expect((await k.preview(M1)).figures).toMatchObject(figures);
    const close = await k.close(M1);
    expect(close).toMatchObject({ close_no: 1, figures });
    expect(close).not.toHaveProperty('late_items');
    const lines = await k.lines(await k.monthId(M1));
    expect(lines.map(l => [l.rule, l.code, l.amount, l.remark, l.date])).toEqual([['P12', '1310', 10000, 'Shuru ka stock jo baad mein likha', last(M1)], ['P12', '3010', -10000, 'Shuru ka stock jo baad mein likha', last(M1)]]);
    expect((await k.get(`/api/accounts/entries/${close.entry.id}`)).narration).toBe(`Mahine ki ginti, ${M1.slice(5, 7)}-${M1.slice(0, 4)}, shuru ka stock, ginti poori nahi`);
    expect([await k.balance('5010'), await k.balance('1310'), (await k.balance('3010')) - capital]).toEqual([0, 11000, -10000]);
    expect(await k.taken(M1)).toEqual({ Oil: [20, 500, 10000] });
    await k.right(M1);
  }, 60_000);

  it('T-6: reopened without a change no entry; the price corrected meanwhile: only the change, both ways', async () => {
    await k.reopen(M1);
    expect(await k.close(M1)).toMatchObject({ close_no: 2, entry: null, figures: { late_opening: '10000.00', food_used: '0.00' } });
    for (const [price, value, step, change] of [['400', '8000.00', 3, -2000], ['450', '9000.00', 4, 1000]] as const) {
      await k.reopen(M1);
      await k.price('Oil', price);
      expect((await k.close(M1)).figures).toMatchObject({ late_opening: value, food_used: '0.00' });
      expect(new Set((await k.stepLines(M1, step)).map(x => x.join()))).toEqual(new Set([`P12,1310,${change}`, `P12,3010,${-change}`]));
    }
    await k.right(M1);
  }, 60_000);

  it('T-6, T-7: a record just being saved at the close: TRY_AGAIN; then a Manager with the lock right closes the counted month', async () => {
    await on(day(M2, 3), () => k.typed('Oil', '2', w.store2));
    await on(last(M2), async () => {
      for (const [place, lines] of [[w.store, { [w.item]: '10', [k.items.Oil!.id]: '20' }], [w.store2, { [k.items.Oil!.id]: '2' }]] as const) {
        const count = await k.post('/api/inventory/counts', { location_id: place, item_ids: Object.keys(lines), count_type: 'DAILY' });
        await k.h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: count.lines.map((x: Json) => ({ line_id: x.id, counted_quantity: (lines as Json)[x.item_id] })) });
        await k.h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
        await k.h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 }, 200);
      }
    }, '22:00');
    const id = await k.monthId(M2);
    const writer = await k.h.admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at) VALUES ($1, $2, $3, 'OPENING', 5, $4::date + interval '10 days')`, [randomUUID(), w.item, w.store2, M2]);
      expect(await k.tried('Closer', 'POST', `/api/accounts/months/${id}/lock`, {})).toMatchObject({ status: 409, error: 'TRY_AGAIN' });
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    expect(await k.preview(M2, 'Closer')).toMatchObject({ can_lock: true, needs_owner: false, figures: { late_opening: '900.00', food_used: '0.00' } });
    expect((await k.close(M2, 'Closer')).figures).toMatchObject({ late_opening: '900.00', food_used: '0.00' });
    expect(await k.taken(M2)).toEqual({ Oil: [2, 450, 900] }); // not the one of the month before
    await k.right(M2);
  }, 60_000);

  it('T-7: another branch; TEMP tables; the runtime role writes no P12 and no close; an amount is a number, not below zero', async () => {
    const id = await k.monthId(M3);
    await on(day(M3, 2), () => k.post('/api/inventory/stock/opening', { item_id: w.item, location_id: w.store2, quantity: '3' }));
    const mine = (await k.preview(M3)).figures;
    expect(mine).toMatchObject({ late_opening: '300.00', food_used: '0.00' });
    await k.h.addUser('Other', 'OWNER', { branch: 'branch-two' });
    const other = async (url: string, body: unknown) => (await k.tried('Other', 'POST', url, body)).body;
    const place = await other('/api/inventory/locations', { name: uniq('Two Store'), location_type: 'STORE' });
    const goods = await other('/api/inventory/items', { item_name: uniq('Two Oil'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', default_price: '70' });
    const two = await on(day(M3, 2), () => other('/api/inventory/stock/opening', { item_id: goods.id, location_id: place.id, quantity: '10' }));
    expect(two).toHaveProperty('id');
    expect((await k.preview(M3)).figures).toEqual(mine);
    // No form writes these: goods of one branch on a place of the other belong to neither.
    await k.asOwner(async q => {
      for (const [item, at] of [[w.item, place.id], [goods.id, w.store]]) await q(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at) VALUES ($1, $2, $3, 'OPENING', 6, $4::date + 2)`, [randomUUID(), item, at, M3]);
    });
    const read = (branch: string) => k.rt(`SELECT r.item_name, r.quantity::float AS quantity, r.rate::float AS rate FROM inventory_accounts_late_opening_read($1, $2, $3, now(), (SELECT array_agg(id) FROM stock_movement WHERE movement_type = 'OPENING' AND created_at < $2::date + 10)) r`, [branch, M3, last(M3)]);
    expect(await read('branch-two')).toEqual([{ item_name: goods.item_name, quantity: 10, rate: 70 }]);
    expect((await read(B)).some(x => x.item_name === goods.item_name)).toBe(false);
    expect((await read(B)).length).toBe(3);
    // What is written after the moment the figures are asked for is not in them: not in the stock, not in the capital.
    const known = async (moment: string) => (await k.rt(`SELECT late_opening::float AS late, jsonb_array_length(late_items) AS items FROM acc_month_figures($1, $2, $3::timestamp AT TIME ZONE 'Asia/Karachi')`, [B, id, moment]))[0];
    expect([await known(`${day(M3, 2)} 11:00`), await known(`${day(M3, 2)} 13:00`)]).toEqual([{ late: 0, items: 0 }, { late: 300, items: 1 }]);

    const client = await k.h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`CREATE TEMP TABLE stock_movement AS SELECT * FROM ${k.h.schema}.stock_movement`);
      await client.query('UPDATE stock_movement SET quantity_delta = 1000000');
      await client.query(`CREATE TEMP TABLE item_cost_history AS SELECT * FROM ${k.h.schema}.item_cost_history`);
      await client.query('UPDATE item_cost_history SET avg_after = 1000000');
      await client.query(`CREATE TEMP TABLE acc_month_close AS SELECT * FROM ${k.h.schema}.acc_month_close WHERE false`);
      expect((await client.query(`SELECT ${k.h.schema}.acc_month_figures($1, $2, now())::text AS f`, [B, id])).rows).toEqual(await k.rt('SELECT acc_month_figures($1, $2, now())::text AS f', [B, id]));
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    for (const sql of [`INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, rule) SELECT gen_random_uuid(), branch_id, entry_id, 90, account_id, 5, 0, 'P12' FROM acc_entry_line LIMIT 1`,
      'INSERT INTO acc_month_close (id) VALUES (gen_random_uuid())', 'UPDATE acc_month_close SET late_opening = 0', `UPDATE acc_month_close SET late_items = '[]'`]) {
      await expect(k.rt(sql)).rejects.toThrow(/permission denied/);
    }
    await expect(k.asOwner(q => q(`UPDATE acc_month_close SET late_opening = 'NaN'`))).rejects.toThrow(/violates check constraint/);
    await expect(k.asOwner(q => q('UPDATE acc_month_close SET late_opening = -1, food_used = food_used - late_opening - 1'))).rejects.toThrow(/acc_month_close_late_opening_check/);
    await expect(k.asOwner(q => q('UPDATE acc_month_close SET late_opening = late_opening + 1'))).rejects.toThrow(/acc_month_close_food/);
    expect(await rows(`SELECT proname FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname IN ('acc_month_figures', 'inventory_accounts_late_opening_read', 'inventory_accounts_rate_without_average', 'acc_close_month')
      AND (proconfig @> ARRAY[$2::text]) AND NOT (proacl::text ~ '[{,]=X/') ORDER BY 1`, [k.h.schema, `search_path=${k.h.schema}, pg_temp`]))
      .toEqual([{ proname: 'acc_close_month' }, { proname: 'acc_month_figures' }, { proname: 'inventory_accounts_late_opening_read' }, { proname: 'inventory_accounts_rate_without_average' }]);
  }, 60_000);
});

describe('the rate of every case, the days that count, and stock without a rate', () => {
  const k = books('late53b');
  const { w, on } = k;
  beforeAll(async () => {
    await k.start();
    for (const [name, price] of [['DayBefore', '100'], ['BeforeCutOff', '60'], ['AfterCutOff', '30'], ['LastHour', '90'], ['HadAverage', '130'], ['ReceiptAfter', '50'], ['PriceChanged', '50'], ['NoPrice', null],
      ['NoReceipt', '500'], ['LateReceipt', null], ['NoRate', null], ['PartUsed', '10'], ['AllUsed', '30'], ['NextMonth', '20']] as const) await k.item(name, price);
    await on(addDays(M1, -1), () => k.typed('DayBefore', '10'));
    await on(M1, () => k.typed('BeforeCutOff', '5'), '08:00');
    await on(M1, () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
  }, 240_000);
  afterAll(() => k.h.tearDown());

  const FIRST = {
    BeforeCutOff: [5, 60, 300], AfterCutOff: [4, 30, 120], LastHour: [1, 90, 90], HadAverage: [5, 100, 500], ReceiptAfter: [10, 50, 500], PriceChanged: [10, 50, 500], NoPrice: [10, 70, 700],
    NoReceipt: [20, 600, 12000], LateReceipt: [4, 90, 360], NoRate: [8, null, null], PartUsed: [20, 10, 200], AllUsed: [10, 30, 300],
  };

  it('T-2, T-3: each at the rate its average takes it for and each once; the food cost is what was really used', async () => {
    await on(M1, () => k.typed('AfterCutOff', '4'), '12:00');
    await on(day(M1, 3), () => k.buy('HadAverage', day(M1, 3), '10', '100'));
    await on(day(M1, 4), async () => {
      await k.typed('HadAverage', '5', w.store2);
      for (const [name, quantity] of [['ReceiptAfter', '10'], ['PriceChanged', '10'], ['NoPrice', '10'], ['NoReceipt', '20'], ['LateReceipt', '4'], ['NoRate', '8'], ['PartUsed', '20'], ['AllUsed', '10']] as const) await k.typed(name, quantity);
    });
    await on(day(M1, 6), async () => { await k.used('PartUsed', '15'); await k.used('AllUsed', '10'); });
    await on(day(M1, 12), async () => {
      await k.buy('HadAverage', day(M1, 12), '10', '200');
      for (const name of ['ReceiptAfter', 'PriceChanged', 'NoPrice']) await k.buy(name, day(M1, 12), '10', '70');
      await k.buy('AllUsed', day(M1, 12), '5', '40');
    });
    await k.price('PriceChanged', '80');
    await k.price('NoReceipt', '600');
    await on(last(M1), () => k.typed('LastHour', '1'), '23:59');
    await on(M2, () => k.typed('NextMonth', '5'), '00:01');
    await on(day(M2, 2), () => k.buy('LateReceipt', day(M1, 25), '6', '90'));
    await k.runNow();
    const late = Object.values(FIRST).reduce((sum, [, , value]) => sum + (value ?? 0), 0);
    // 15 at 10 and 10 at 30: nothing else was eaten.
    const figures = { opening_stock: '1000.00', purchases: '5840.00', late_opening: `${late}.00`, food_used: '450.00' };
    const seen = await k.preview(M1);
    expect(seen.figures).toMatchObject(figures);
    expect(seen.unvalued).toMatchObject([{ item_id: k.items.NoRate!.id, reason: 'NO_RATE' }]);
    expect((await k.close(M1)).figures).toMatchObject(figures);
    expect(await k.taken(M1)).toEqual(FIRST);
    await k.right(M1);

    // Sold below zero before its first receipt: that receipt took in nothing either, so today's default price, not a rate worked back from it.
    const below = async (stock: string) => k.asOwner(q => q('UPDATE item_cost_history SET stock_before = $2 WHERE item_id = $1', [k.items.AllUsed!.id, stock]));
    await below('-3');
    expect(await k.rt(`SELECT inventory_accounts_rate_without_average($1, $2, $3::timestamp AT TIME ZONE 'Asia/Karachi')::float AS rate`, [B, k.items.AllUsed!.id, day(M1, 4)])).toEqual([{ rate: 30 }]);
    await below('0');
  }, 120_000);

  it('T-4: rated in the next month: taken there, and only that one; the earlier month closed again takes it back', async () => {
    await k.price('NoRate', '25');
    expect((await k.close(M2)).figures).toMatchObject({ late_opening: '300.00', food_used: '0.00' });
    expect(await k.taken(M2)).toEqual({ NoRate: [8, 25, 200], NextMonth: [5, 20, 100] });
    await k.right(M2);
    await k.right(M1);

    await k.reopen(M1);
    expect((await k.close(M1)).figures).toMatchObject({ food_used: '450.00' });
    expect(new Set((await k.stepLines(M1, 2)).map(x => x.join()))).toEqual(new Set(['P12,1310,200', 'P12,3010,-200']));
    await k.right(M1);
    expect(await k.checks(M2)).toMatchObject({ all_equal: false, closing_stock: { difference: '200.00' } });
    await k.reopen(M2);
    expect((await k.close(M2)).figures).toMatchObject({ late_opening: '100.00', food_used: '0.00' });
    expect(await k.taken(M2)).toEqual({ NextMonth: [5, 20, 100] });
    expect(new Set((await k.stepLines(M2, 2)).map(x => x.join()))).toEqual(new Set(['P12,3010,200', 'P12,1310,-200']));
    for (const month of [M1, M2]) await k.right(month);
  }, 60_000);
});

describe('the first receipt in a later month, and a changed default price', () => {
  const k = books('late53d');
  const { w, on, rows } = k;
  /** [opening, purchases, late opening, closing, food] of a close. */
  const numbers = ({ figures: f }: Json) => [f.opening_stock, f.purchases, f.late_opening, f.closing_stock, f.food_used].map(Number);
  let capital = 0;
  beforeAll(async () => {
    await k.start();
    for (const [name, price] of [['Start', '40'], ['StartNoPrice', null], ['Sugar', '500'], ['Ghee', '50'], ['Never', '100']] as const) await k.item(name, price);
  }, 180_000);
  afterAll(() => k.h.tearDown());

  it('T-4b: the opening entry (10.2), made after a receipt and a price change, takes old goods at what the receipt took them for', async () => {
    await on(addDays(M1, -1), async () => { await k.typed('Start', '10'); await k.typed('StartNoPrice', '5'); });
    await on(day(M1, 2), async () => { await k.buy('Start', day(M1, 2), '10', '70'); await k.buy('StartNoPrice', day(M1, 2), '5', '12'); });
    await k.price('Start', '70');
    await on(M1, () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
    expect(await k.balance('1310')).toBe(460); // 10 x 40 and 5 x 12, not 10 x 70
    capital = await k.balance('3010');
  }, 60_000);

  it('T-4a: closed before the receipt and reopened after it, and closed only after it: food 0, the capital holds the goods once, no second entry', async () => {
    await on(day(M1, 20), async () => { await k.typed('Sugar', '20'); await k.typed('Never', '3'); });
    await k.runNow();
    expect(numbers(await k.close(M1))).toEqual([460, 760, 10300, 11520, 0]);
    await on(day(M2, 2), () => k.buy('Sugar', day(M2, 2), '20', '900'));
    await on(day(M2, 10), () => k.typed('Ghee', '10'));
    await on(day(M3, 2), () => k.buy('Ghee', day(M3, 2), '10', '90'));
    await k.price('Sugar', '900');
    await k.price('Ghee', '90');
    await k.runNow();
    const [second, third] = [[11520, 18000, 500, 30020, 0], [30020, 900, 0, 30920, 0]];
    expect(numbers(await k.close(M2))).toEqual(second);
    expect(numbers(await k.close(M3))).toEqual(third);
    expect(await k.taken(M2)).toEqual({ Ghee: [10, 50, 500] });
    for (const [month, figures] of [[M1, [460, 760, 10300, 11520, 0]], [M2, second], [M3, third]] as const) {
      await k.reopen(month);
      const again = await k.close(month);
      expect([numbers(again), again.entry]).toEqual([figures, null]);
    }
    expect([(await k.balance('3010')) - capital, await k.balance('5010')]).toEqual([-10800, 0]);
    for (const month of [M1, M2, M3]) await k.right(month);
  }, 90_000);

  it('T-4b: no receipt ever: the changed price is food of the month closed after it, and the capital\'s once the earlier ones are closed again', async () => {
    await k.price('Never', '150');
    await k.reopen(M3);
    expect(numbers(await k.close(M3))).toEqual([30020, 900, 0, 31070, -150]);
    await k.reopen(M1);
    expect(numbers(await k.close(M1))).toEqual([460, 760, 10450, 11670, 0]);
    expect(numbers(await (k.reopen(M2).then(() => k.close(M2))))).toEqual([11670, 18000, 500, 30170, 0]);
    expect(numbers(await (k.reopen(M3).then(() => k.close(M3))))).toEqual([30170, 900, 0, 31070, 0]);
    expect([(await k.balance('3010')) - capital, await k.balance('5010')]).toEqual([-10950, 0]);
    for (const month of [M1, M2, M3]) await k.right(month);
    // The opening stock read again now: as its entry took it.
    const read = await k.rt(`SELECT item_id, unit_cost::float AS rate, cost_source, value::float AS value FROM inventory_accounts_stock_read($1, $2, now())`, [B, M1]);
    const of = (name: string) => read.find(x => x.item_id === k.items[name]!.id);
    expect([of('Start'), of('StartNoPrice')]).toMatchObject([{ rate: 40, cost_source: 'RECEIPT', value: 400 }, { rate: 12, cost_source: 'RECEIPT', value: 60 }]);
  }, 60_000);

  it('Checks with 5,000 late items: in a moment; only the one its close does not hold is named', async () => {
    await k.reopen(M3);
    await k.asOwner(async q => {
      await q(`INSERT INTO item_master SELECT r.* FROM item_master i CROSS JOIN generate_series(1, 5000) n CROSS JOIN LATERAL jsonb_populate_record(NULL::item_master, to_jsonb(i)
        || jsonb_build_object('id', gen_random_uuid(), 'item_code', 'LATE-' || n, 'item_name', 'Late ' || n, 'default_price', 7)) r WHERE i.id = $1`, [k.items.Never!.id]);
      await q(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at) SELECT gen_random_uuid(), id, $1, 'OPENING', 3, $2::date + 10 FROM item_master WHERE item_code LIKE 'LATE-%'`, [w.store, M3]);
    });
    expect(numbers(await k.close(M3))).toEqual([30170, 900, 105000, 136070, 0]);
    const began = Date.now();
    await k.right(M3);
    expect(Date.now() - began).toBeLessThan(3000);
    const one = (await rows(`SELECT id FROM item_master WHERE item_code = 'LATE-77'`))[0]!.id;
    const id = await k.monthId(M3);
    await k.asOwner(q => q(`UPDATE acc_month_close c SET late_items = (SELECT jsonb_agg(x) FROM jsonb_array_elements(c.late_items) x WHERE x->>'item_id' <> $1) WHERE c.month_id = $2 AND jsonb_array_length(c.late_items) = 5000`, [one, id]));
    expect(await k.checks(M3)).toMatchObject({ all_equal: false, differences: 0, unbooked_opening: [{ item_name: 'Late 77', location_name: 'Main Store', quantity: '3.000000', unit: 'KG' }] });
  }, 120_000);
});

describe('a close held up past midnight', () => {
  const k = books('late53e');
  const M0 = firstOf(today);
  beforeAll(async () => {
    await k.world(M0);
    await k.opening({ 1020: '50000', 1110: '100000' });
  }, 180_000);
  afterAll(() => k.h.tearDown());

  it('T-7: begun before the month was over it does not lock, although the month is over when it goes on', async () => {
    const lock = async () => (await k.rows('SELECT acc_close_month($1, $2, $3, ARRAY(SELECT id FROM stock_location)) AS a', [B, await k.monthId(M0), k.h.users.Owner!.id]))[0]!.a;
    await expect(lock()).rejects.toThrow(/MONTH_NOT_OVER/);
    await k.rows(`CREATE OR REPLACE FUNCTION acc_today() RETURNS date LANGUAGE sql STABLE AS $f$ SELECT '${firstOf(addDays(M0, 31))}'::date $f$`);
    expect(await lock()).toBe('NOT_SETTLED');
    expect(await k.rows('SELECT 1 FROM acc_month_close')).toEqual([]);
  }, 60_000);
});

describe('T-5: a month closed wrong before the upgrade', () => {
  const k = books('late53c');
  const { w, on, rows } = k;
  const up = () => runAuthoritativeMigrate(connectionString, k.h.schema);
  const down = () => runAuthoritativeMigrateDown(connectionString, k.h.schema);
  const grants = () => applyRuntimeGrants(k.h.admin, k.h.role, k.h.schema);
  const definition = (schema: string) => rows(`
    SELECT 'f ' || p.oid::regprocedure::text || pg_get_functiondef(p.oid) AS line FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prokind = 'f'
    UNION ALL SELECT 'c ' || c.relname || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || a.attnotnull || COALESCE(pg_get_expr(d.adbin, d.adrelid), '')
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT 'k ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = $1::regnamespace
    UNION ALL SELECT 't ' || t.tgenabled::text || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
    UNION ALL SELECT 'v ' || viewname || definition FROM pg_views WHERE schemaname = $2 ORDER BY 1`, [schema, schema]).then(list => list.map(x => x.line as string));
  const contents = async () => rows(`SELECT (SELECT md5(string_agg(x::text, '|' ORDER BY id)) FROM acc_entry_line x) AS lines, (SELECT md5(string_agg(x::text, '|' ORDER BY id)) FROM acc_entry x) AS entries,
    (SELECT md5(string_agg((to_jsonb(x) - 'late_opening' - 'late_items')::text, '|' ORDER BY id)) FROM acc_month_close x) AS closes`);
  /** As the program of that day: the lock itself is the same function. */
  const closeBefore = async (month: string) => expect(await k.settled(async () => (await rows('SELECT acc_close_month($1, $2, $3, $4) AS a', [B, await k.monthId(month), k.h.users.Owner!.id, [w.store, w.store2]]))[0]!.a, x => x === 'NOT_SETTLED')).toBe('LOCKED');
  beforeAll(async () => {
    await k.start();
    await on(M1, () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
    await k.item('Oil', '500');
    await on(day(M1, 5), () => k.bill(day(M1, 5), '10', '100'));
    await on(day(M1, 20), () => k.typed('Oil', '20'));
    await k.runNow();
  }, 180_000);
  afterAll(() => k.h.tearDown());

  it('Up, Down and Up again are exact and change no row', async () => {
    const fresh = `${k.h.schema}_old`;
    const folder = await mkdtemp(join(tmpdir(), 'late53-'));
    await rows(`CREATE SCHEMA ${fresh}`);
    try {
      const name = (list: string[]) => list.map(x => x.replaceAll(fresh, k.h.schema).replaceAll(`${k.h.schema}.`, '')).sort();
      const files = readdirSync(resolve('migrations')).filter(file => file < `${MIGRATION}.sql`);
      await Promise.all(files.map(file => copyFile(resolve('migrations', file), join(folder, file))));
      await runAuthoritativeMigrate(connectionString, fresh, undefined, folder);
      const old = name(await definition(fresh));
      const [now, held] = [await definition(k.h.schema), await contents()];
      await down();
      expect(name(await definition(k.h.schema))).toEqual(old);
      await up();
      expect(await definition(k.h.schema)).toEqual(now);
      await down();
      expect(await contents()).toEqual(held);
    } finally {
      await rows(`DROP SCHEMA ${fresh} CASCADE`);
      await rm(folder, { recursive: true });
    }
  }, 240_000);

  it('two months closed by the schema before; after the upgrade Checks names the stock, no figure has changed; reopened and closed again it is right', async () => {
    await closeBefore(M1);
    await closeBefore(M2);
    expect(await k.balance('5010')).toBe(-10000);
    const held = await contents();
    await up();
    await grants();
    expect((await up()).stdout).toContain('No migrations to run!');
    expect(await contents()).toEqual(held);
    expect((await k.monthOf(M1)).close.figures).toMatchObject({ late_opening: '0.00', food_used: '-10000.00', closing_stock: '11000.00' });
    const named = { item_name: k.items.Oil!.name, location_name: 'Main Store', date: day(M1, 20), quantity: '20.000000', unit: 'KG' };
    expect(await k.checks(M1)).toMatchObject({ all_equal: false, differences: 0, closing_stock: { difference: '0.00' }, unbooked_opening: [named] });
    const csv = (await k.h.ok('Accountant', 'GET', `/api/accounts/checks/export.csv?month=${M1.slice(0, 7)}`)).body;
    expect(csv).toContain(`\r\nOpening stock not in the books,Item,Place,Quantity,Unit\r\n${named.date},${named.item_name},Main Store,20,KG\r\n`);
    await k.right(M2);
    const later = (await k.monthOf(M2)).close;
    // Nothing closed by itself: the running month does not take it either.
    expect((await k.preview(M3)).figures).toMatchObject({ late_opening: '0.00', food_used: '0.00' });

    await k.reopen(M1);
    expect((await k.checks(M1)).unbooked_opening).toEqual([]); // an open month is right at its close
    expect((await k.close(M1)).figures).toMatchObject({ late_opening: '10000.00', food_used: '0.00', closing_stock: '11000.00' });
    expect(new Set((await k.stepLines(M1, 2)).map(x => x.join()))).toEqual(new Set(['P12,1310,10000', 'P12,3010,-10000', 'P11,5010,10000', 'P11,1310,-10000']));
    expect(await k.balance('5010')).toBe(0);
    expect((await k.monthOf(M2)).close).toEqual(later);
    for (const month of [M1, M2]) await k.right(month);
  }, 120_000);

  it('Down is refused once a close took such stock, and also when one only listed it without a rate', async () => {
    await expect(down()).rejects.toThrow(/Rollback of 202612310960 refused/);
    await k.asOwner(async q => {
      await q(`UPDATE acc_entry_line SET rule = 'P11' WHERE rule = 'P12'`);
      await q('UPDATE acc_month_close SET food_used = food_used - late_opening, late_opening = 0');
    });
    await expect(down()).rejects.toThrow(/Rollback of 202612310960 refused/);
    expect((await rows('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1'))[0]!.name).toBe(MIGRATION);
  }, 60_000);
});
