import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { accountsDays } from './helpers/accounts-days.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir 11.1 with the accounts of 10.2 and 10.3 (docs/engineering/mahir-11.1-activity-contract.md 3, 13) on real PostgreSQL:
 * what people do in Accounting is in the activity log; the entries the system posts by itself are not.
 */
const s = salesDays('mahir111acc');
const { h, f, days } = s;
const a = accountsDays(h, f, index => days[index]!);
const { API, post, get, rows, accountId } = a;
const start = `${addDays(`${s.today.slice(0, 8)}01`, -1).slice(0, 8)}01`;
const log = async (query = 'section=ACCOUNTING', who = 'Owner'): Promise<Json[]> => (await h.ok(who, 'GET', `/api/activity?${query}&limit=100`)).json();
const changes = (row: Json | undefined) => row?.changes.map((c: Json) => [c.label, c.before, c.after]);

beforeAll(async () => {
  await s.seed();
  const head = (await rows(`SELECT id FROM pos_expense_head WHERE name = 'Gas'`))[0]!.id as string;
  const wallet = (await post('Owner', '/api/pos/payment-methods', { name: 'Wallet A', kind: 'ONLINE', reference_required: false, sort_order: 5 })).id as string;
  await post('Owner', `${API}/setup`, { start_date: start });
  const link = async (url: string, code: string | null) => h.ok('Owner', 'PUT', `${API}/links/${url}`, { account_id: code === null ? null : await accountId(code) }, 200);
  await link(`heads/${head}`, '6040');
  await link(`heads/${head}`, null);
  await link(`methods/${wallet}`, '1110');
  await a.moveDay(days[0]!, start);
  await a.moveDay(days[1]!, addDays(start, 1));
  await a.saveOpening({ 1020: '50000' });
  await post('Owner', `${API}/posting/run`, {}, 200);
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('Accounting in the activity log', () => {
  it('an automatic entry is posted and is no row: not in the section, not in Khaas kaam, not in the counts', async () => {
    const auto = await rows(`SELECT id FROM acc_entry WHERE kind = 'AUTO'`);
    expect(auto.length).toBeGreaterThan(0);
    expect(await h.count(`SELECT count(*) AS n FROM acc_audit WHERE actor_id IS NULL`)).toBeGreaterThanOrEqual(auto.length);
    const all = await log();
    expect(all.length).toBeGreaterThan(4);
    expect(all.every(row => row.who !== null)).toBe(true);
    expect(JSON.stringify(all)).not.toMatch(/AE-0|Counter, din/);
    expect(all.filter(row => row.important)).toEqual([]);
    expect((await get('Owner', '/api/activity/counts')).sections.find((x: Json) => x.section === 'ACCOUNTING').count).toBe(all.length);
  });

  it('a link is told with its head or payment method and the account, also when it is taken away; the opening balances by their name', async () => {
    const all = await log();
    const links = all.filter(row => /ka khata/.test(row.text)).reverse();
    expect(links.map(row => [row.kind, row.text])).toEqual([
      ['CREATE', 'ne kharche "Gas" ka khata chuna'], ['CHANGE', 'ne kharche "Gas" ka khata badla'], ['CREATE', 'ne payment ke tareeqe "Wallet A" ka khata chuna'],
    ]);
    expect(changes(links[0])).toEqual([['Khata', null, expect.stringMatching(/^6040 /)]]);
    expect(changes(links[1])).toEqual([['Khata', expect.stringMatching(/^6040 /), 'Khali']]);
    const opening = all.find(row => /shuru ka hisaab/.test(row.text))!;
    expect(changes(opening)).toContainEqual(['Qism', null, 'Shuru ka hisaab']);
    expect(JSON.stringify(all)).not.toMatch(/naam nahi mila|ne ek kaam kiya|"OPENING"/);
  });

  it('the purchase tax setting of 10.4b is told in words, with what was chosen', async () => {
    await h.ok('Owner', 'PUT', `${API}/purchase-tax`, { claimed_back: false }, 200);
    const row = (await log()).find(r => /ki setting badli/.test(r.text));
    expect(row).toMatchObject({ kind: 'CHANGE', text: 'ne "Kharid ka tax" ki setting badli' });
    expect(changes(row)).toEqual([['Sarkar se wapas lena hai', null, 'Nahi']]);
  });

  it('without accounts.ledger.view there is no Accounting', async () => {
    await h.addUser('Seer', 'MANAGER', { overrides: [['activity.view', 'GRANT']] });
    expect((await h.call('Seer', 'GET', '/api/activity?section=ACCOUNTING')).statusCode).toBe(403);
  });
});
