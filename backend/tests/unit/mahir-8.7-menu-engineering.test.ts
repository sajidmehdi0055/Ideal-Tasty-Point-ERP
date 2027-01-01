import { describe, expect, it } from 'vitest';
import { ClosedDayCache } from '../../src/pos/domain/closed-day-cache.js';
import { menuEngineeringCsv } from '../../src/pos/domain/menu-engineering-csv.js';
import {
  categorySum, earnsFrom, figuresOf, groupOf, menuEngineeringQuerySchema, sellsFrom, taxNote, type MenuEngineeringReport, type MenuRow, type Sold,
} from '../../src/pos/domain/menu-engineering.js';

/** Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md M-9 to M-12, AC-5, AC-9): the group rule, the query and the CSV. */
/** `sale` and `cost` are of one piece, in rupees. */
const sold = (quantity: number, sale: number, cost: number): Sold => ({ quantity, sale: BigInt(quantity) * BigInt(sale) * 100n, cost: BigInt(quantity) * BigInt(cost) * 100n });
const groups = (rows: Sold[]) => rows.map(x => groupOf(x, categorySum(rows)));
/** The rule as the contract says it, by plain division, for figures small enough. */
const plain = (rows: Sold[]) => {
  const quantity = rows.reduce((sum, x) => sum + x.quantity, 0);
  const profit = rows.reduce((sum, x) => sum + Number(x.sale - x.cost), 0);
  return rows.map(x => `${x.quantity >= 0.7 * (quantity / rows.length) - 1e-9}${Number(x.sale - x.cost) / x.quantity >= Math.max(0, profit / quantity) - 1e-9}`);
};
const NAMES: Record<string, string> = { STAR: 'truetrue', SELLS: 'truefalse', EARNS: 'falsetrue', NEITHER: 'falsefalse' };

describe('the group of an item inside its category (M-9)', () => {
  it('the Pizza table of the approved design, with the lines of its chart', () => {
    const pizza = [sold(340, 980, 520), sold(210, 1450, 720), sold(420, 650, 390), sold(95, 1550, 690), sold(150, 1050, 600), sold(120, 690, 410)];
    expect(groups(pizza)).toEqual(['STAR', 'STAR', 'SELLS', 'EARNS', 'NEITHER', 'NEITHER']);
    expect(sellsFrom(categorySum(pizza))).toBe(156);
    expect(figuresOf(pizza, 183_785_000n)).toEqual({ quantity: 1335, sale: '1298250.00', cost: '696550.00', cost_pct: '53.7', profit: '601700.00', share: '32.7', profit_each: '450.71' });
  });

  it('exactly 70 % of the average quantity sells, one piece less does not; the line is the smallest quantity that sells', () => {
    // 70 + 130 = 200, average 100: 70 is the line. 69 + 131: the same average.
    expect(groups([sold(70, 10, 5), sold(130, 10, 5)])).toEqual(['STAR', 'STAR']);
    expect(groups([sold(69, 10, 5), sold(131, 10, 5)])).toEqual(['EARNS', 'STAR']);
    expect(sellsFrom({ items: 2, quantity: 200, profit: 0n })).toBe(70);
    expect(sellsFrom({ items: 2, quantity: 201, profit: 0n })).toBe(71); // 70.35
    for (const [items, quantity] of [[3, 10], [7, 1000], [6, 1335]] as const) {
      const from = sellsFrom({ items, quantity, profit: 0n });
      const sells = (q: number) => ['STAR', 'SELLS'].includes(groupOf(sold(q, 1, 0), { items, quantity, profit: 0n }));
      expect([sells(from), from > 0 && sells(from - 1)]).toEqual([true, false]);
    }
  });

  it('exactly the average profit per piece earns, a paisa under it does not', () => {
    const ten: Sold = { quantity: 10, sale: 1000n, cost: 0n };
    expect(groups([ten, ten])).toEqual(['STAR', 'STAR']);
    expect(groups([{ ...ten, cost: 1n }, ten])).toEqual(['SELLS', 'STAR']);
    // 1/3 has no end as a decimal: equal stays equal.
    expect(groups([{ quantity: 3, sale: 1n, cost: 0n }, { quantity: 6, sale: 2n, cost: 0n }])).toEqual(['EARNS', 'STAR']);
  });

  it('a single item is compared with nothing (PKQ-360), also at a loss or without a profit', () => {
    for (const one of [sold(1, 100, 50), sold(1, 100, 150), sold(500, 100, 100)]) expect(groups([one])).toEqual(['ALONE']);
  });

  it('a loss never earns, so it is never a star (PKQ-358): the smaller of two, by a paisa; no profit and no loss is compared as any other; price 0; equal items', () => {
    // -50 and -10 a piece, average -30: above the average, but a loss. The same where it sells little.
    expect(groups([sold(10, 100, 150), sold(10, 100, 110)])).toEqual(['SELLS', 'SELLS']);
    expect(groups([sold(100, 100, 150), sold(1, 100, 110)])).toEqual(['SELLS', 'NEITHER']);
    const loss: Sold = { quantity: 10, sale: 0n, cost: 5000n };
    expect(groups([loss, { quantity: 10, sale: 1000n, cost: 1001n }])).toEqual(['SELLS', 'SELLS']);
    expect(groups([loss, { quantity: 10, sale: 1000n, cost: 1000n }])).toEqual(['SELLS', 'STAR']);
    // The line of the chart: the average, or 0 when that is a loss.
    expect([earnsFrom(categorySum([loss])), earnsFrom(categorySum([sold(2, 100, 60)]))]).toEqual(['0.00', '40.00']);
    expect(groups([sold(10, 0, 20), sold(10, 100, 50)])).toEqual(['SELLS', 'STAR']);
    expect(groups([sold(5, 100, 40), sold(5, 100, 40), sold(5, 100, 40)])).toEqual(['STAR', 'STAR', 'STAR']);
  });

  it('stays exact with figures above 2^53, and equals the rule by division for small ones', () => {
    const huge = 9_000_000_000_000_001n;
    const all = { items: 2, quantity: 2_000_000, profit: 2n * huge };
    expect(groupOf({ quantity: 1_000_000, sale: huge, cost: 0n }, all)).toBe('STAR');
    expect(groupOf({ quantity: 1_000_000, sale: huge - 1n, cost: 0n }, all)).toBe('SELLS');
    let seed = 7;
    const next = (max: number) => { seed = (seed * 48271) % 2147483647; return seed % max; };
    for (let round = 0; round < 300; round += 1) {
      const rows = Array.from({ length: 2 + next(6) }, () => sold(1 + next(40), next(60), next(50)));
      expect(groups(rows).map(x => NAMES[x])).toEqual(plain(rows));
    }
  });

  it('shares are of the whole report\'s profit, none when that is 0 or less; no sale has no cost %', () => {
    expect(figuresOf([sold(1, 0, 10)], 5000n)).toMatchObject({ cost_pct: null, profit: '-10.00', share: '-20.0' });
    expect(figuresOf([sold(1, 10, 0)], 0n).share).toBeNull();
    expect(figuresOf([sold(1, 10, 0)], -1n).share).toBeNull();
    expect(figuresOf([], 100n)).toMatchObject({ quantity: 0, profit_each: null, cost_pct: null });
  });
});

describe('the query', () => {
  it('31 days, one view, a category or "deals", a group only in the list', () => {
    const ok = (value: object) => menuEngineeringQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-31', ...value }).success;
    const id = '00000000-0000-4000-8000-000000000001';
    for (const good of [{ view: 'summary' }, { view: 'items', group: 'APART' }, { view: 'items', group: 'ALONE' }, { view: 'items', group: 'STAR', category_id: 'deals', order_type: 'DELIVERY' }, { view: 'summary', category_id: id }]) expect([good, ok(good)]).toEqual([good, true]);
    for (const bad of [{}, { view: 'chart' }, { view: 'summary', group: 'STAR' }, { view: 'items', group: 'star' }, { view: 'items', category_id: 'DEALS' }, { view: 'items', order_type: 'X' }, { view: 'items', branch_id: 'b' },
      { view: 'items', to: '2027-01-01' }, { view: 'items', from: undefined }]) expect([bad, ok(bad)]).toEqual([bad, false]);
  });
});

describe('the closed days in memory', () => {
  it('keeps at most as many as asked, the oldest out', () => {
    const cache = new ClosedDayCache<number>(2);
    [1, 2, 3].forEach(x => cache.set(`d${x}`, x));
    expect([cache.get('d1'), cache.get('d2'), cache.get('d3')]).toEqual([undefined, 2, 3]);
    const all = new ClosedDayCache<number>();
    for (let x = 0; x < 1000; x += 1) all.set(`d${x}`, x);
    expect(all.get('d0')).toBe(0);
  });
});

describe('the CSV', () => {
  const row = (extra: Partial<MenuRow>): MenuRow => ({
    key: 'k', kind: 'ITEM', category_id: 'c', category: 'Pizza', name: 'Tikka', size: 'Large', only_size: false, state: 'KNOWN', quantity: 2, sale: '20.00', price: '10.00', cost: '4.00',
    cost_pct: '40.0', profit_each: '6.00', profit: '12.00', share: '100.0', group: 'STAR', previous_group: 'NEW', ...extra,
  });
  const none = { cost: null, cost_pct: null, profit_each: null, profit: null, share: null, group: null };
  const report = (extra: Partial<MenuEngineeringReport> = {}): MenuEngineeringReport => ({
    view: 'items', from: '2026-12-01', to: '2026-12-01', order_type: null, category_id: null, group: null, days: 1, open: false, category_options: [], previous: null,
    totals: { quantity: 2, sale: '20.00', cost: '8.00', cost_pct: '40.0', profit: '12.00', share: '100.0', profit_each: '6.00', items: 1, no_recipe: 1, no_rate: 1, profit_pct: '60.0' },
    groups: [], categories: [], rows: [row({}), row({ name: '=1+1', category: '@x', size: '+S', ...none, state: 'NO_RECIPE', previous_group: null }), row({ ...none, state: 'NO_RATE', previous_group: 'NOT_SOLD' }),
      row({ ...none, state: 'NOTHING_LEFT', quantity: 0, previous_group: 'SELLS' }), row({ group: 'ALONE', previous_group: 'ALONE' })],
    apart: { items: 3, sale: '60.00' }, item_sale: '85.00', tax: '0.00', server_time: 'now',
    addons: { sale: '5.00', cost: null, profit: null, without_cost: 1, rows: [{ key: 'a', name: '-Dip', state: 'NO_RECIPE', quantity: 1, sale: '5.00', price: '5.00', cost: null, profit_each: null, profit: null }] }, ...extra,
  });
  const lines = (r: MenuEngineeringReport) => menuEngineeringCsv(r).replace(/^\ufeff/, '').trimEnd().split('\r\n');

  it('the rows, the total, the add-ons, the notes; a name that is a formula is text', () => {
    const all = lines(report());
    expect(all.slice(0, 9)).toEqual([
      'line,category,item,size,quantity,price,cost,cost_percent,profit_each,amount,profit,profit_percent,group,group_before',
      'ITEM,Pizza,Tikka,Large,2,10.00,4.00,40.0,6.00,20.00,12.00,100.0,Star,Naya item',
      "ITEM,'@x,'=1+1,'+S,2,10.00,,,,20.00,,,Recipe nahi,",
      'ITEM,Pizza,Tikka,Large,2,10.00,,,,20.00,,,Rate nahi,Nahi bika',
      'ITEM,Pizza,Tikka,Large,0,10.00,,,,20.00,,,Sab cancel,"Bikta hai, munafa kam"',
      'ITEM,Pizza,Tikka,Large,2,10.00,4.00,40.0,6.00,20.00,12.00,100.0,Muqabla nahi,Muqabla nahi',
      'TOTAL,,,,2,,,40.0,6.00,20.00,12.00,100.0,,',
      'APART,,"3 items, lagat maloom nahi",,4,,,,,60.00,,,,',
      "ADDON,,'-Dip,,1,5.00,,,,5.00,,,Recipe nahi,",
    ]);
    expect(all.slice(9).map(x => x.slice(0, 5))).toEqual(['NOTE,', 'NOTE,', 'NOTE,']);
    expect(all[9]).toContain('nuqsan mein bikne wala item kabhi Star nahi hota. Jis category mein muqable ke liye ek hi item ho');
  });
  it('the bills\' tax (T-6, T-7): one note before the others when there was some, else the file as it was', () => {
    const [without, with_] = [lines(report()), lines(report({ item_sale: '2000.00', tax: '204.50' }))];
    expect(with_.filter(x => !without.includes(x))).toEqual([expect.stringMatching(/^NOTE,"Item sale Rs 2,000\.00 − bill ka tax Rs 204\.50 = Rs 1,795\.50 \(poori report\)",/)]);
    expect(with_.filter(x => !x.includes('bill ka tax Rs'))).toEqual(without);
    expect(with_.at(-4)).toContain('bill ka tax');
    expect(taxNote({ item_sale: '1234567.89', tax: '0.01' })).toBe('Item sale Rs 1,234,567.89 − bill ka tax Rs 0.01 = Rs 1,234,567.88 (poori report)');
  });
  it('no row for items without a cost when there are none', () => {
    expect(lines(report({ rows: [row({})], apart: { items: 0, sale: '0.00' } })).some(x => x.startsWith('APART'))).toBe(false);
  });
  it('no add-ons in the file of one category or one group: they are of the whole report', () => {
    for (const one of [{ category_id: 'c' }, { group: 'STAR' as const }]) expect(lines(report(one)).some(x => x.startsWith('ADDON'))).toBe(false);
  });
});
