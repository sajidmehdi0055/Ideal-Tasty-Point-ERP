import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { specialDaysFrom } from '../../src/pos/persistence/special-days-sql.js';
import type { SpecialDayRow } from '../../src/pos/domain/special-days.js';
import { BRANCH, createHarness } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * CRM-4, special days, on real PostgreSQL through the real routes as the runtime role (docs/engineering/
 * crm-4-special-days-contract.md, AC-1 to AC-10). Only the days of other years ask the read itself, with a chosen "today".
 */
const h = createHarness('crm4');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DAYS = '/api/pos/special-days';
const CALLS = '/api/pos/follow-up-calls';
const day = (n: number) => new Date(Date.now() + 5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const md = (n: number) => day(n).slice(5);
const send = async (who: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: unknown, headers?: Record<string, string>) => {
  const response = await h.call(who, method, url, body, headers);
  return { status: response.statusCode, body: response.json() as Json, next: response.headers['x-next-cursor'] as string | undefined };
};
const outcome = async (...args: Parameters<typeof send>) => {
  const { status, body } = await send(...args);
  return [status, body.error];
};
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
let seq = 0;
const customer = (extra: Json = {}) => f.customer({ credit_allowed: false, credit_limit: '0', name: `Customer ${seq += 1}`, ...extra }) as Promise<Json>;
const patch = (who: string, id: string, body: Json) => send(who, 'PATCH', `/api/pos/customers/${id}`, body);
const detail = (id: string, who = 'Manager') => get(who, `/api/pos/customers/${id}`) as Promise<Json>;
const days = async (id: string) => {
  const { birthday, date_of_birth, special_days } = await detail(id);
  return { birthday, date_of_birth, special_days };
};
const audits = async (id: string) => (await h.admin.query(
  `SELECT action, before_data AS before, after_data AS after FROM pos_money_audit WHERE entity_type = 'CUSTOMER' AND entity_id = $1 ORDER BY occurred_at, id`, [id])).rows as Json[];
const list = async (query = '', who = 'Manager') => (await get(who, `${DAYS}?limit=100${query}`)) as SpecialDayRow[];
const of = async (id: string, query = '') => (await list(query)).filter(row => row.customer.id === id);
const makeFor = (id: string, extra: Json = {}, retry = key()) => send('Manager', 'POST', CALLS, {
  customer_ids: [id], kind: 'SPECIAL_DAY', assigned_to: h.users.Cashier!.id, due_date: day(0), ...extra,
}, { 'idempotency-key': retry });
const answer = (callId: string, extra: Json, version = 1) => h.ok('Manager', 'POST', `${CALLS}/${callId}/answer`, { expected_version: version, ...extra }, 200);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Editor', 'CASHIER', { overrides: [['customer.credit.manage', 'GRANT']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
}, 300_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-1 to AC-3: the days of a customer', () => {
  it('a birthday with or without its year: the last one written stays', async () => {
    const { id } = await customer({ birthday: '02-29' });
    expect(await days(id)).toEqual({ birthday: '02-29', date_of_birth: null, special_days: [] });
    expect((await audits(id))[0]!.after).toMatchObject({ birthday: '02-29' });
    // The Counter and the form send null for an empty date: the birthday without a year stays.
    expect((await patch('Manager', id, { date_of_birth: null, city: 'Lahore' })).status).toBe(200);
    expect((await days(id)).birthday).toBe('02-29');
    await patch('Manager', id, { date_of_birth: '1990-03-14' });
    expect(await days(id)).toEqual({ birthday: null, date_of_birth: '1990-03-14', special_days: [] });
    expect((await audits(id)).at(-1)).toMatchObject({ before: { birthday: '02-29', date_of_birth: null }, after: { birthday: null, date_of_birth: '1990-03-14' } });
    await patch('Manager', id, { birthday: '03-15' });
    expect(await days(id)).toEqual({ birthday: '03-15', date_of_birth: null, special_days: [] });
    await patch('Manager', id, { birthday: null });
    expect((await days(id)).birthday).toBeNull();
    for (const bad of [{ birthday: '02-30' }, { birthday: '04-31' }, { birthday: '13-01' }, { birthday: '3-1' }, { birthday: '1990-03-14' }, { birthday: '03-14', date_of_birth: '1990-03-14' }]) {
      expect([bad, await outcome('Manager', 'PATCH', `/api/pos/customers/${id}`, bad)]).toEqual([bad, [400, 'VALIDATION_ERROR']]);
    }
  });

  it('none, one, two named days; the list replaces both; the same again writes nothing', async () => {
    const [one, two] = [{ name: 'Shadi ki salgirah', day: '01-01' }, { name: 'Bete ki salgirah', day: '02-29' }];
    const { id } = await customer({ special_days: [one, two] });
    expect((await days(id)).special_days).toEqual([one, two]);
    const before = (await audits(id)).length;
    await patch('Manager', id, { special_days: [one, two] });
    expect(await audits(id)).toHaveLength(before);
    await patch('Manager', id, { special_days: [two] });
    expect((await days(id)).special_days).toEqual([two]);
    const last = (await audits(id)).at(-1)!;
    expect(last.before).toEqual({ special_days: [one, two] });
    expect(last.after).toMatchObject({ special_days: [two] });
    await patch('Manager', id, { special_days: [{ name: 'x'.repeat(60), day: '12-31' }] });
    for (const special_days of [[one, two, one], [{ name: 'x'.repeat(61), day: '01-01' }], [{ name: 'a\nb', day: '01-01' }], [{ name: ' ', day: '01-01' }], [{ name: 'x' }], null]) {
      expect(await outcome('Manager', 'PATCH', `/api/pos/customers/${id}`, { special_days })).toEqual([400, 'VALIDATION_ERROR']);
    }
    // Half a character: stored and audited like every other text.
    expect((await patch('Manager', id, { special_days: [{ name: 'a\ud800b', day: '12-31' }] })).status).toBe(200);
    await patch('Manager', id, { special_days: [] });
    expect((await days(id)).special_days).toEqual([]);
  });

  it('days and the other fields leave each other alone', async () => {
    const { id } = await customer({ credit_allowed: true, credit_limit: '5000', allergy: 'Anda', birthday: '05-05', special_days: [{ name: 'Dukan', day: '06-06' }] });
    await patch('Manager', id, { blacklisted: true, blacklist_reason: 'Paisay nahi diye' });
    const rest = async () => {
      const row = await detail(id);
      return { ...row, birthday: null, special_days: null, updated_at: null };
    };
    const before = await rest();
    await patch('Manager', id, { birthday: '05-06', special_days: [] });
    expect(await rest()).toEqual(before);
    await patch('Manager', id, { special_days: [{ name: 'Dukan', day: '06-06' }] });
    await patch('Manager', id, { credit_limit: '100', active: false, note: 'Purana customer', allergy: null });
    expect(await days(id)).toEqual({ birthday: '05-06', date_of_birth: null, special_days: [{ name: 'Dukan', day: '06-06' }] });
  });
});

describe('AC-4: rights', () => {
  it('named days and the list are for Owner and Manager, also when a Cashier may edit customers', async () => {
    const { id } = await customer({ birthday: md(1), special_days: [{ name: 'Dukan', day: md(1) }] });
    for (const who of ['Cashier', 'Editor']) expect(await outcome(who, 'GET', DAYS)).toEqual([403, 'FORBIDDEN']);
    expect(await outcome('Screen', 'GET', DAYS)).toEqual([403, 'STATION_NOT_ALLOWED']);
    expect((await patch('Editor', id, { alt_phone: '0300 7654321', birthday: '07-07' })).status).toBe(200);
    for (const special_days of [[], [{ name: 'Mera', day: '01-01' }]]) {
      expect(await outcome('Editor', 'PATCH', `/api/pos/customers/${id}`, { special_days })).toEqual([403, 'FORBIDDEN']);
    }
    expect(await outcome('Editor', 'POST', '/api/pos/customers', { name: 'N', phone: '0301 1112223', credit_allowed: false, credit_limit: '0', special_days: [] })).toEqual([403, 'FORBIDDEN']);
    for (const who of ['Cashier', 'Editor']) {
      const seen = await detail(id, who);
      expect(seen.birthday).toBe('07-07');
      expect(seen).not.toHaveProperty('special_days');
    }
    expect((await days(id)).special_days).toHaveLength(1);
    // The Counter's route takes neither, and its answers and the lists show neither.
    expect((await send('Cashier', 'POST', '/api/pos/customers/counter', { name: 'C', phone: '0301 1112224', birthday: '01-01' })).status).toBe(400);
    expect((await get('Manager', '/api/pos/customers?limit=1') as Json[])[0]).not.toHaveProperty('birthday');
    // The database repeats it.
    await expect(h.admin.query(`UPDATE pos_customer SET special_day_1_name = 'Mera', updated_by = $2 WHERE id = $1`, [id, h.users.Editor!.id])).rejects.toThrow(/Only an Owner or Manager/);
  });
});

describe('AC-5 to AC-7: the list', () => {
  it('today and the 7th day are in, yesterday and the 8th are out; 30 likewise; two days are two rows', async () => {
    const { id } = await customer({ special_days: [{ name: 'Aaj', day: md(0) }, { name: 'Saatwan', day: md(6) }], birthday: md(7) });
    expect((await of(id)).map(row => [row.name, row.date, row.in_days, row.what])).toEqual([['Aaj', day(0), 0, 'NAMED'], ['Saatwan', day(6), 6, 'NAMED']]);
    expect((await of(id, '&days=30')).map(row => row.in_days)).toEqual([0, 6, 7]);
    await patch('Manager', id, { special_days: [{ name: 'Kal tha', day: md(-1) }, { name: 'Teeswan', day: md(29) }], birthday: md(30) });
    expect(await of(id)).toEqual([]);
    expect((await of(id, '&days=30')).map(row => row.name)).toEqual(['Teeswan']);
    for (const query of ['?days=8', '?days=0', '?x=1', '?cursor=abc']) expect((await send('Manager', 'GET', DAYS + query)).status).toBe(400);
  });

  it('the age with a year; born today is no birthday yet; the marks', async () => {
    const born = `${Number(day(2).slice(0, 4)) - 36}${day(2).slice(4)}`; // 36: a leap year stays one
    const grown = await customer({ date_of_birth: born });
    expect(await of(grown.id)).toEqual([{ date: day(2), in_days: 2, what: 'BIRTHDAY', name: null, age: 36, open_call: false, answered: null,
      customer: { id: grown.id, name: grown.name, phone: grown.phone, blacklisted: false, level: null, last_order_at: null } }]);
    const baby = await customer({ date_of_birth: day(0) });
    expect(await of(baby.id)).toEqual([]);
    await patch('Manager', grown.id, { blacklisted: true, blacklist_reason: 'Paisay nahi diye' });
    expect((await of(grown.id))[0]!.customer.blacklisted).toBe(true);
    await h.ok('Manager', 'PUT', `/api/pos/customers/${grown.id}/no-contact`, { no_contact: true });
    expect(await of(grown.id)).toEqual([]);
    await h.ok('Manager', 'PUT', `/api/pos/customers/${grown.id}/no-contact`, { no_contact: false });
    await patch('Manager', grown.id, { active: false });
    expect(await of(grown.id)).toEqual([]);
    expect(await list('&days=30', 'Other')).toEqual([]);
  });

  it('29 February, leap years and the end of the year', async () => {
    const leap = await customer({ date_of_birth: '2000-02-29', name: 'A leap' });
    const eve = await customer({ birthday: '02-28', name: 'B eve' });
    const years = await customer({ special_days: [{ name: 'Naya saal', day: '01-01' }, { name: 'Purana saal', day: '12-31' }], name: 'C year' });
    const mine = new Set([leap.id, eve.id, years.id]);
    const from = async (today: string, span = 7) => (await specialDaysFrom(h.admin, BRANCH, today, { days: span, limit: 100 }))
      .rows.filter(row => mine.has(row.customer.id)).map(row => [row.customer.name, row.date, row.age]);
    expect(await from('2027-02-25')).toEqual([['A leap', '2027-02-28', 27], ['B eve', '2027-02-28', null]]);
    expect(await from('2028-02-25')).toEqual([['B eve', '2028-02-28', null], ['A leap', '2028-02-29', 28]]);
    expect(await from('2027-03-01', 30)).toEqual([]);
    expect(await from('2026-12-31')).toEqual([['C year', '2026-12-31', null], ['C year', '2027-01-01', null]]);
  });

  it('pages without a gap or a double, also between two days of one customer on one date', async () => {
    await Promise.all(Array.from({ length: 5 }, (_, index) => customer({ name: index % 2 ? 'Same Name' : 'same name', birthday: md(3), special_days: [{ name: 'x', day: md(3) }, { name: 'y', day: md(3) }] })));
    const whole = await list();
    const paged: SpecialDayRow[] = [];
    let cursor = '';
    do {
      const { body, next } = await send('Manager', 'GET', `${DAYS}?limit=2${cursor}`);
      paged.push(...body as SpecialDayRow[]);
      cursor = next ? `&cursor=${encodeURIComponent(next)}` : '';
    } while (cursor);
    expect(paged).toEqual(whole);
    expect(whole.map(row => row.date)).toEqual([...whole.map(row => row.date)].sort());
    expect(whole.length).toBeGreaterThanOrEqual(15);
  });
});

describe('AC-8, AC-9: the call of a day', () => {
  it('marks only its own date, whatever its due day becomes', async () => {
    const { id } = await customer({ special_days: [{ name: 'Pehla', day: md(1) }, { name: 'Doosra', day: md(2) }] });
    const { status, body } = await makeFor(id, { special_date: day(1), due_date: day(1) });
    expect(status).toBe(201);
    const callId = body.calls[0].id;
    expect((await of(id)).map(row => [row.open_call, row.answered])).toEqual([[true, null], [true, null]]);
    await h.ok('Manager', 'POST', `${CALLS}/${callId}/change`, { expected_version: 1, due_date: day(5) }, 200);
    await answer(callId, { answer: 'NO_ANSWER', next_date: day(4) }, 2);
    expect((await of(id))[0]).toMatchObject({ open_call: true, answered: null });
    await answer(callId, { answer: 'WILL_ORDER' }, 3);
    expect((await of(id)).map(row => [row.name, row.open_call, row.answered])).toEqual([
      ['Pehla', false, { at: expect.any(String), answer: 'WILL_ORDER' }], ['Doosra', false, null]]);
  });

  it('a wrong number shows, and gives way to a later talk; a cancelled call and one made elsewhere count for nothing', async () => {
    const { id } = await customer({ birthday: md(1) });
    const done = async (extra: Json, reply: Json) => answer((await makeFor(id, extra)).body.calls[0].id, reply);
    const shown = async () => (await of(id))[0]!.answered?.answer ?? null;
    await done({}, { answer: 'WILL_ORDER' });
    expect(await shown()).toBeNull();
    const cancelled = (await makeFor(id, { special_date: day(1) })).body.calls[0].id;
    await h.ok('Manager', 'POST', `${CALLS}/${cancelled}/cancel`, { expected_version: 1, reason: 'Ghalti se' }, 200);
    expect(await shown()).toBeNull();
    for (const [reply, expected] of [['WRONG_NUMBER', 'WRONG_NUMBER'], ['NOT_NOW', 'NOT_NOW'], ['COMPLAINED', 'COMPLAINED'], ['WRONG_NUMBER', 'COMPLAINED']]) {
      await done({ special_date: day(1) }, { answer: reply });
      expect(await shown()).toBe(expected);
    }
    await done({ special_date: day(1) }, { answer: 'NO_CONTACT' });
    expect(await of(id)).toEqual([]);
  });

  it('refuses a special_date that does not fit; a repeated key gives the same call', async () => {
    const [one, two] = [await customer(), await customer()];
    for (const bad of [{ kind: 'OTHER', special_date: day(1) }, { customer_ids: [one!.id, two!.id], special_date: day(1) }, { special_date: '01-01' }]) {
      const { status, body } = await makeFor(one!.id, bad);
      expect([status, body.error]).toEqual([400, 'VALIDATION_ERROR']);
    }
    for (const special_date of [day(-1), day(366)]) expect((await makeFor(one!.id, { special_date })).body.error).toBe('FOLLOW_UP_DATE_INVALID');
    const retry = key();
    const first = await makeFor(one!.id, { special_date: day(1) }, retry);
    expect((await makeFor(one!.id, { special_date: day(1) }, retry)).body).toEqual(first.body);
    expect((await makeFor(one!.id, { special_date: day(2) }, retry)).status).toBe(409);
  });
});

describe('AC-10: the way back (last)', () => {
  it('Down refuses while a day or a call for one exists, and changes nothing; without them Down and Up', async () => {
    const url = process.env.TEST_DATABASE_URL!;
    const shape = async () => (await h.admin.query(`SELECT string_agg(column_name, ',' ORDER BY column_name) AS c FROM information_schema.columns
      WHERE table_schema = $1 AND (column_name LIKE 'special_da%' OR column_name = 'birthday')`, [h.schema])).rows[0].c;
    const before = await shape();
    await runAuthoritativeMigrateDownTo(url, h.schema, '202612310800_pos_customer_special_days');
    const down = () => runAuthoritativeMigrateDown(url, h.schema);
    const clear = async (statement: string) => {
      await expect(down()).rejects.toThrow(/Rollback of CRM-4 refused/);
      const client = await h.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL session_replication_role = replica');
        await client.query(statement);
        await client.query('COMMIT');
      } finally { client.release(); }
    };
    await clear('UPDATE pos_customer SET birthday = NULL');
    await clear('UPDATE pos_customer SET special_day_1 = NULL, special_day_1_name = NULL, special_day_2 = NULL, special_day_2_name = NULL');
    await clear('UPDATE pos_follow_up_call SET special_date = NULL');
    await down();
    expect(await shape()).toBeNull();
    await runAuthoritativeMigrate(url, h.schema);
    expect(await shape()).toBe(before);
  });
});
