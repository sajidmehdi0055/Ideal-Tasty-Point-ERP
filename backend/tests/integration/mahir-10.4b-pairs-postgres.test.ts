import { afterAll, beforeAll, expect, it } from 'vitest';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { accountsDays } from './helpers/accounts-days.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir parity slice 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3 "Once", 7 point 3) on real PostgreSQL
 * through the API: a supplier paid from the counter with the cashier's Cash out, without it and with a wrong one; the counter cash
 * and the supplier fall once; what the Manager sees of a proposed pair, and that his confirmation waits for the Owner (PKQ-260).
 */
const s = salesDays('mahir104bp');
const { h, f, days } = s;
const a = accountsDays(h, f, index => days[index]!);
const { API, post, get, tried, rows } = a;
const start = `${s.today.slice(0, 8)}01`;
let supplier = '';
const balance = async (code: string) => Number((await rows(`SELECT COALESCE(sum(debit - credit), 0)::text AS b FROM acc_ledger_line l JOIN acc_account x ON x.id = l.account_id
  WHERE x.code = $1 AND x.branch_id = 'branch-main'`, [code]))[0]!.b);
const pairs = async (who = 'Owner') => await get(who, `${API}/to-sort/pairs`) as unknown as Json[];
/** "Run now" until no event waits. */
const events = async () => {
  for (let n = 0; n < 30; n += 1) {
    if ((await post('Owner', `${API}/posting/run`, {}, 200)).pending_events.length === 0) return;
    await new Promise(done => setTimeout(done, 100));
  }
};
async function day(outs: [string, string][], date: string): Promise<void> {
  days.push((await post('Owner', '/api/pos/days/start', {})).id);
  await f.openShift('Cashier', f.m().counter, '6000');
  for (const [amount, reason] of outs) await post('Cashier', `/api/pos/shifts/${(await f.currentShift('Cashier')).id}/cash-entries`, { kind: 'CASH_OUT', amount, reason });
  await a.closeDay(days.at(-1)!, ['Cashier']);
  await a.moveDay(days.at(-1)!, date);
  await a.run();
}
const pay = (amount: string) => post('Owner', '/api/inventory/supplier-payments', { direction: 'TO_SUPPLIER', supplier_id: supplier, amount, parts: [{ method: 'CASH', cash_from: 'COUNTER', amount }] });
const confirm = (who: string, pair: Json) => tried(who, 'POST', '/to-sort/entries',
  { entry_date: s.today, narration: 'Ek hi paisa', settles: pair.lines.map((x: Json) => ({ line_id: x.line_id, amount: pair.amount })), lines: [] });

beforeAll(async () => {
  await s.seed();
  await h.addUser('Accountant', 'ACCOUNTANT');
  await post('Owner', `${API}/setup`, { start_date: start });
  for (const { id } of await rows('SELECT id FROM pos_order WHERE business_day_id = $1 AND paid_at IS NULL', [days[2]])) await f.payLater('Cashier', id, f.payment('348.00', [f.cash('348.00')]));
  await a.closeDay(days[2]!, ['Cashier']);
  for (const index of [0, 1, 2]) await a.moveDay(days[index]!, addDays(start, -4 + index));
  await a.saveOpening({});
  supplier = (await post('Owner', '/api/inventory/suppliers', { name: 'Supplier One', type: 'CREDIT' })).id;
}, 240_000);
afterAll(async () => { await h.tearDown(); });

it('the cashier wrote the Cash out: proposed, never by itself; the Manager sees his "To sort" lines and his confirmation waits', async () => {
  await day([['2000', 'Supplier One ko diya']], addDays(s.today, s.today === start ? 0 : -1));
  const [counter, toSort] = [await balance('1010'), await balance('1910')];
  expect(await pairs()).toEqual([]);
  const paid = await pay('2000');
  await events();
  const [pair, ...others] = await pairs();
  expect(others).toEqual([]);
  expect(pair).toMatchObject({ amount: '2000.00', lines: [{ rule: 'C10', remark: 'Supplier One ko diya', debit: '2000.00', left_amount: '2000.00' }, { rule: 'P4', remark: `${paid.number}, Supplier One`, credit: '2000.00' }] });
  // Nothing more than the list shows him, and no entry behind it opens.
  const list = (await get('Manager', `${API}/to-sort`)).lines as Json[];
  expect(await pairs('Manager')).toEqual([pair]);
  for (const line of pair!.lines) {
    expect(list).toContainEqual(line);
    expect(await tried('Manager', 'GET', `/entries/${line.entry_id}`)).toMatchObject({ status: 404 });
  }
  expect((await h.call('Cashier', 'GET', `${API}/to-sort/pairs`)).statusCode).toBe(403);
  const his = await confirm('Manager', pair!);
  expect(his).toMatchObject({ status: 201, body: { kind: 'SORT', state: 'WAITING' } });
  expect(await pairs()).toEqual([]);
  await post('Owner', `${API}/entries/${his.body.id}/decision`, { decision: 'APPROVE' }, 200);
  // The counter gave the cash once, the supplier got it once, nothing is left between.
  expect([await balance('1010'), await balance('2010'), await balance('1910')]).toEqual([counter, 2000, toSort - 2000]);
}, 120_000);

it('two that fit, another amount, or too many days between: nothing proposed; without a Cash out the line stays; a payment and its reversal: proposed', async () => {
  await day([['500', 'Aaa'], ['500', 'Bbb'], ['300', 'Ccc'], ['700', 'Ddd'], ['800', 'Eee']], s.today);
  await pay('500');
  await pay('299');
  // One Cash out and two payments of its amount.
  await pay('800');
  await pay('800');
  await events();
  // Two Cash outs of 500 for one payment, 300 against 299, and the 800: on the same day, still nobody is asked "yes, the same?".
  expect((await rows(`SELECT left_amount::int AS a, (debit > 0) AS out, count(*)::int AS n FROM acc_to_sort_line WHERE left_amount IN (500, 800) GROUP BY 1, 2 ORDER BY 1, 2`)))
    .toEqual([{ a: 500, out: false, n: 1 }, { a: 500, out: true, n: 2 }, { a: 800, out: false, n: 2 }, { a: 800, out: true, n: 1 }]);
  expect(await pairs()).toEqual([]);
  await a.asOwner(q => q(`UPDATE acc_entry SET entry_date = entry_date - 3, event_date = event_date - 3 WHERE source_kind = 'POS_DAY' AND source_id = $1`, [days.at(-1)]));
  await pay('700');
  await events();
  expect(await pairs()).toEqual([]);
  // 299 without a Cash out: it is still to be sorted.
  expect(((await get('Owner', `${API}/to-sort`)).lines as Json[]).filter(x => x.credit === '299.00')).toHaveLength(1);
  const wrong = await pay('123');
  await post('Owner', `/api/inventory/supplier-payments/${wrong.id}/reversal`, { reason: 'x' });
  await events();
  const [pair, ...others] = await pairs('Accountant');
  expect([pair!.amount, pair!.lines.map((x: Json) => x.rule).sort(), others]).toEqual(['123.00', ['P4', 'P8'], []]);
  expect(await confirm('Owner', pair!)).toMatchObject({ status: 201, body: { state: 'POSTED' } });
  expect(await pairs()).toEqual([]);
}, 120_000);
