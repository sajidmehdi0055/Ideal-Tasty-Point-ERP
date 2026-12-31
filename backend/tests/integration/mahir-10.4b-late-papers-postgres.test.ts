import { afterEach, expect, it } from 'vitest';
import { purchaseBooks, type Json } from './helpers/purchase-books.js';

/**
 * Mahir parity slice 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 4 "Late papers") on real PostgreSQL: a
 * paper of a locked month that is written later. The stock and the ledger of a month hold the same papers, so the food cost of a
 * month never moves because of one, whether the month is reopened or not, and over all months nothing is lost.
 */
let k: ReturnType<typeof purchaseBooks>;
let no = 0;
const API = '/api/accounts';

/** September is empty. 100 kg at 100 on 5 October; counted 60 on the 31st and locked: food 4,000, stock 6,000. */
async function october(): Promise<Json> {
  k = purchaseBooks(`mahir104bl${no += 1}`);
  await k.world('2026-09-01');
  await k.on('2026-09-01', () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
  await lock('2026-09-01');
  const bill = await k.on('2026-10-05', () => k.bill('2026-10-05', '100', '100'));
  await k.runNow();
  await countOf('2026-10-31', '60');
  await lock('2026-10-01');
  expect(await food('2026-10-01')).toEqual([4000, 6000]);
  return bill;
}
afterEach(async () => { await k.h.tearDown(); });
async function countOf(date: string, quantity: string): Promise<void> {
  const count = await k.on(date, () => k.startCount(k.w.store, quantity), '23:00');
  await k.on(date, () => k.finalise(count), '23:30');
}
const lock = async (start: string, accept?: string[]) => {
  const answer = await k.close(start, 'Owner', accept);
  expect([answer.status, answer.error]).toEqual([200, undefined]);
};
const reopen = async (start: string) => k.post(`${API}/months/${await k.monthId(start)}/reopen`, { reason: 'x' }, 200);
/** [food used, closing stock] of the last lock; the ledger holds the same stock on that day. */
async function food(start: string): Promise<number[]> {
  const { figures } = (await k.monthOf(start)).close;
  const last = (await k.rows(`SELECT to_char(end_date, 'YYYY-MM-DD') AS d FROM acc_month WHERE start_date = $1::date`, [start]))[0]!.d;
  expect(await k.balance('1310', last)).toBe(Number(figures.closing_stock));
  return [Number(figures.food_used), Number(figures.closing_stock)];
}
/** No red day in the three months; every opening is the closing before; Σ food = purchases − returns − wastage − the last closing. */
async function allAdds(): Promise<void> {
  for (const month of ['2026-09', '2026-10', '2026-11']) expect(await k.get(`${API}/checks?month=${month}`)).toMatchObject({ month, differences: 0, pending_events: [] });
  const sums = (await k.rows(`WITH c AS (SELECT DISTINCT ON (c.month_id) c.*, m.start_date FROM acc_month_close c JOIN acc_month m ON m.id = c.month_id ORDER BY c.month_id, c.close_no DESC)
    SELECT sum(food_used)::float AS food, (sum(purchases) - sum(returned - returned_lost) - sum(wasted) - (SELECT closing_stock FROM c ORDER BY start_date DESC LIMIT 1))::float AS expected,
      (SELECT count(*)::int FROM c a JOIN c b ON b.start_date = (a.start_date + interval '1 month')::date WHERE a.closing_stock <> b.opening_stock) AS breaks FROM c`))[0]!;
  expect(sums).toEqual({ food: sums.expected, expected: sums.expected, breaks: 0 });
}
const entryDays = async (id: string) => [...new Set((await k.lines(id)).map(l => `${l.event} ${l.date}`))];

it('a bill of 30 October written on 5 November, October reopened and locked twice: food 4,000 stays, November 0', async () => {
  await october();
  const late = await k.on('2026-11-05', () => k.bill('2026-10-30', '20', '100'));
  await k.on('2026-11-05', k.runNow);
  expect(await entryDays(late.bill.id)).toEqual(['2026-10-30 2026-11-05']);
  for (let n = 0; n < 2; n += 1) {
    await reopen('2026-10-01');
    await lock('2026-10-01');
    expect(await food('2026-10-01')).toEqual([4000, 6000]);
  }
  await lock('2026-11-01', [k.w.store]);
  expect(await food('2026-11-01')).toEqual([0, 8000]);
  await reopen('2026-10-01');
  await lock('2026-10-01');
  expect([await food('2026-10-01'), await food('2026-11-01')]).toEqual([[4000, 6000], [0, 8000]]);
  await allAdds();
}, 120_000);

it('without reopening: a bill of October written in December before November is locked. November waits for its entry, then its food is right', async () => {
  await october();
  const late = await k.on('2026-12-05', () => k.bill('2026-10-30', '10', '100'));
  // Its entry will stand on "today", but its goods are in the stock of November already.
  expect((await k.monthOf('2026-11-01'))).toMatchObject({ unposted_events: 1, allowed: { lock: false } });
  const id = await k.monthId('2026-11-01');
  expect(await k.get(`${API}/months/${id}/close-preview`)).toMatchObject({ blocked_by: ['MONTH_HAS_UNPOSTED'], unposted_events: [{ source_id: late.bill.id }] });
  expect(await k.close('2026-11-01', 'Owner', [k.w.store])).toMatchObject({ status: 409, error: 'MONTH_HAS_UNPOSTED', body: { unposted_events: [{ source_id: late.bill.id }] } });
  await expect(k.rt('SELECT acc_close_month($1, $2, $3, $4::uuid[])', ['branch-main', id, k.h.users.Owner!.id, [k.w.store]])).rejects.toThrow(/MONTH_HAS_UNPOSTED/);
  await k.on('2026-12-05', k.runNow);
  await lock('2026-11-01', [k.w.store]);
  expect(await food('2026-11-01')).toEqual([0, 6000]);
  await allAdds();
  expect(await k.balance('1310')).toBe(7000);
}, 120_000);

it('a late return and a late wastage: neither is food of October, nor back out of November', async () => {
  const bill = await october();
  const back = await k.on('2026-11-05', () => k.giveBack(bill, '10'));
  await k.asOwner(q => q(`UPDATE purchase_return SET return_date = '2026-10-30' WHERE id = $1`, [back.id]));
  const waste = await k.on('2026-10-30', () => k.waste('5'));
  await k.on('2026-11-05', k.runNow);
  expect([await entryDays(back.id), await entryDays(waste.id)]).toEqual([['2026-10-30 2026-11-05'], ['2026-10-30 2026-11-05']]);
  await reopen('2026-10-01');
  await lock('2026-10-01', [k.w.store]);
  expect(await food('2026-10-01')).toEqual([4000, 6000]);
  await lock('2026-11-01', [k.w.store]);
  expect(await food('2026-11-01')).toEqual([0, 4500]);
  await allAdds();
}, 120_000);

it('two late papers over two months at other rates: each in its own month only, the rate difference is not lost', async () => {
  await october();
  await k.on('2026-11-05', () => k.bill('2026-09-28', '10', '110'));
  await k.on('2026-11-06', () => k.bill('2026-10-29', '20', '130', { discount_value: '7', other_charges: '3' }));
  await k.on('2026-11-06', k.runNow);
  await reopen('2026-09-01');
  await lock('2026-09-01', [k.w.store]);
  expect(await food('2026-09-01')).toEqual([0, 0]);
  await reopen('2026-10-01');
  await lock('2026-10-01', [k.w.store]);
  expect(await food('2026-10-01')).toEqual([4000, 6000]);
  await countOf('2026-11-30', '80');
  await lock('2026-11-01');
  // 6,000 + 1,100 + 2,596 = 9,696 for 90 kg; the average is 101.43 a kg after the first bill, 109.97 after both.
  const [used, closing] = await food('2026-11-01');
  expect(used! + closing!).toBeCloseTo(9696, 2);
  await allAdds();
}, 120_000);

it('goods of the last day written after midnight into a place nobody counted: the place is named', async () => {
  await october();
  await k.on('2026-11-05', () => k.bill('2026-11-05', '10', '100'));
  await countOf('2026-11-30', '69');
  await k.on('2026-12-01', () => k.bill('2026-11-30', '5', '100', {}, [], k.w.store2), '00:30');
  await k.runNow();
  expect(await k.close('2026-11-01')).toMatchObject({ status: 409, error: 'MONTH_COUNT_MISSING', body: { places: [{ location_id: k.w.store2, name: 'Second Store', items: 1, open_counts: 0 }] } });
  await lock('2026-11-01', [k.w.store2]);
  expect(await food('2026-11-01')).toEqual([100, 7400]);
}, 120_000);
