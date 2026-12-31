import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * CRM-3, follow-up calls and "do not contact", on real PostgreSQL through the real routes as the runtime role
 * (docs/engineering/crm-3-follow-up-calls-contract.md, AC-1 to AC-13 and AC-15). Only the day of a call that is already
 * late is written by the schema owner.
 */
const h = createHarness('crm3');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const CALLS = '/api/pos/follow-up-calls';
/** The Karachi day `n` days from now. */
const day = (n: number) => new Date(Date.now() + 5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const idem = (value = key()) => ({ 'idempotency-key': value });
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const send = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown, headers?: Record<string, string>) => {
  const response = await h.call(who, method, url, body, headers);
  return { status: response.statusCode, body: response.json() as Json, headers: response.headers };
};
const outcome = async (...args: Parameters<typeof send>) => {
  const { status, body } = await send(...args);
  return [status, body.error];
};
let seq = 0;
const customer = (name = `Customer ${seq += 1}`, extra: Json = {}) => f.customer({ credit_allowed: false, credit_limit: '0', name, ...extra }) as Promise<Json>;
const id = (who: string) => h.users[who]!.id;
const body = (customers: Json[], extra: Json = {}) =>
  ({ customer_ids: customers.map(row => row.id), kind: 'WIN_BACK', assigned_to: id('Cashier'), due_date: day(0), ...extra });
const make = async (customers: Json[], extra: Json = {}, who = 'Manager') =>
  (await h.ok(who, 'POST', CALLS, body(customers, extra), 201, idem())).json().calls as { id: string; customer_id: string }[];
/** One new customer with one new call. */
const one = async (extra: Json = {}, person: Json = {}) => {
  const who = await customer(undefined, person);
  return { who, id: (await make([who], extra))[0]!.id };
};
const read = (callId: string, who = 'Manager') => get(who, `${CALLS}/${callId}`) as Promise<Json>;
const answer = (who: string, callId: string, extra: Json) => send(who, 'POST', `${CALLS}/${callId}/answer`, { expected_version: 1, ...extra });
const open = async (who: string, query = '') => (await get(who, `${CALLS}?limit=100${query}`) as Json[]).map(row => row.id as string);
const history = (who: string, query = '') => get(who, `${CALLS}/history?limit=100${query}`) as Promise<Json[]>;
const marks = async (customerId: string) => (await h.admin.query(
  `SELECT before_data, after_data, actor_id FROM pos_money_audit WHERE entity_id = $1 AND after_data ? 'no_contact_via' ORDER BY occurred_at, id`, [customerId])).rows;
const contact = (customerId: string, value: unknown, who = 'Manager') => send(who, 'PUT', `/api/pos/customers/${customerId}/no-contact`, { no_contact: value });
const calls = async () => Number((await h.admin.query('SELECT count(*) AS n FROM pos_follow_up_call')).rows[0].n);

/** A call of the past, as the schema owner with the triggers off. */
async function late(callId: string, due: string) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query('UPDATE pos_follow_up_call SET due_date = $2 WHERE id = $1', [callId, due]);
    await client.query('UPDATE pos_follow_up_event SET due_date = $2 WHERE call_id = $1', [callId, due]);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('Blocked', 'CASHIER', { overrides: [['crm.followup.view', 'DENY']] });
  await h.addUser('Leaver', 'CASHIER');
  await h.addUser('Pushed', 'CASHIER', { overrides: [['crm.followup.manage', 'GRANT']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
}, 300_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-1 to AC-3: making', () => {
  it('one and several: each open at version 1 with its first step', async () => {
    const people = [await customer(), await customer(), await customer(undefined, { preference: 'Extra raita' })];
    const made = await make(people, { kind: 'THANK_YOU', subject: '  Naya platter ', due_date: day(1) });
    expect(made.map(call => call.customer_id).sort()).toEqual(people.map(row => row.id).sort());
    const call = await read(made.find(row => row.customer_id === people[2]!.id)!.id);
    expect(call).toMatchObject({
      version: 1, status: 'OPEN', kind: 'THANK_YOU', subject: 'Naya platter', due_date: day(1), overdue: false, tries: 0, last_try_at: null,
      assigned_to: { id: id('Cashier'), name: 'Cashier Person', available: true }, created_by_name: 'Manager Person',
      customer: { id: people[2]!.id, name: people[2]!.name, phone: people[2]!.phone, active: true, blacklisted: false, preference: 'Extra raita', level: null, first_order_at: null, last_order_at: null },
    });
    expect(call.steps).toEqual([{ event_no: 1, at: expect.any(String), action: 'MADE', answer: null, note: null, by_name: 'Manager Person', assigned_to_name: 'Cashier Person', due_date: day(1) }]);
  });

  it('refuses what is not a call', async () => {
    const who = await customer();
    const before = await calls();
    for (const bad of [{ customer_ids: [] }, { customer_ids: [who.id, who.id] }, { customer_ids: Array.from({ length: 101 }, () => crypto.randomUUID()) }, { kind: 'SALE' },
      { subject: 'x'.repeat(201) }, { subject: 'a\nb' }, { due_date: '30-12-2026' }, { assigned_to: null }, { note: 'x' }]) {
      expect([bad, await outcome('Manager', 'POST', CALLS, body([who], bad), idem())]).toEqual([bad, [400, 'VALIDATION_ERROR']]);
    }
    for (const due_date of [day(-1), day(366)]) expect(await outcome('Manager', 'POST', CALLS, body([who], { due_date }), idem())).toEqual([400, 'FOLLOW_UP_DATE_INVALID']);
    for (const assigned_to of [id('Keeper'), id('Blocked'), id('Screen'), id('Other'), crypto.randomUUID()]) {
      expect(await outcome('Manager', 'POST', CALLS, body([who], { assigned_to }), idem())).toEqual([400, 'FOLLOW_UP_PERSON_INVALID']);
    }
    expect((await outcome('Manager', 'POST', CALLS, body([who])))[0]).toBe(400); // no Idempotency-Key
    expect(await calls()).toBe(before);
    await make([who], { due_date: day(365), assigned_to: id('Owner') });
  });

  it('100 at once; all or nothing, naming every blocked one', async () => {
    const many = await Promise.all(Array.from({ length: 100 }, () => customer()));
    expect(await make(many)).toHaveLength(100);
    const [fine, off, marked, busy] = [await customer(), await customer('Off'), await customer('Marked'), await customer('Busy')];
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${off.id}`, { active: false });
    expect((await contact(marked.id, true)).status).toBe(200);
    await make([busy]);
    const before = await calls();
    const refused = await send('Manager', 'POST', CALLS, body([fine, off, marked, busy]), idem());
    expect([refused.status, refused.body.error]).toEqual([409, 'CUSTOMERS_NOT_CALLABLE']);
    expect(Object.fromEntries((refused.body.customers ?? refused.body.details.customers).map((row: Json) => [row.name, row.reason])))
      .toEqual({ Off: 'INACTIVE', Marked: 'NO_CONTACT', Busy: 'OPEN_CALL' });
    expect(await outcome('Manager', 'POST', CALLS, body([fine, { id: crypto.randomUUID() }]), idem())).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect(await calls()).toBe(before);
  }, 60_000);

  it('a blacklisted customer may be called', async () => {
    const who = await customer();
    await h.ok('Manager', 'PUT', `/api/pos/customers/${who.id}/blacklist`, { blacklisted: true, reason: 'Fake orders' });
    expect((await read((await make([who]))[0]!.id)).customer.blacklisted).toBe(true);
  });

  it('a repeat gives the same calls, another body 409; at once: one set; two makers of one customer: one wins', async () => {
    const [a, b] = [await customer(), await customer()];
    const headers = idem();
    const first = await send('Manager', 'POST', CALLS, body([a, b], { assigned_to: id('Leaver') }), headers);
    await h.admin.query('UPDATE app_user SET active = false WHERE id = $1', [id('Leaver')]);
    const again = await send('Manager', 'POST', CALLS, body([a, b], { assigned_to: id('Leaver') }), headers);
    expect([again.status, again.body, again.headers['idempotent-replay']]).toEqual([201, first.body, 'true']);
    expect(await outcome('Manager', 'POST', CALLS, body([a]), headers)).toEqual([409, 'IDEMPOTENCY_CONFLICT']);

    const c = await customer();
    const same = idem();
    const twice = await Promise.all([1, 2].map(() => send('Manager', 'POST', CALLS, body([c]), same)));
    expect(twice.map(row => row.status)).toEqual([201, 201]);
    expect(twice[0]!.body).toEqual(twice[1]!.body);
    const d = await customer();
    const race = await Promise.all(['Manager', 'Owner', 'Manager'].map(who => send(who, 'POST', CALLS, body([d]), idem())));
    expect(race.map(row => [row.status, row.body.error]).sort()).toEqual([[201, undefined], [409, 'CUSTOMERS_NOT_CALLABLE'], [409, 'CUSTOMERS_NOT_CALLABLE']]);
  });
});

describe('AC-4 to AC-7: answering, "do not contact"', () => {
  it('"no answer" needs a day and stays open; every other answer closes; a new call is possible after it', async () => {
    const { who, id: callId } = await one();
    for (const bad of [{ answer: 'NO_ANSWER' }, { answer: 'NOT_NOW', next_date: day(1) }, { answer: 'MAYBE' }, { answer: 'NOT_NOW', note: 'x'.repeat(501) }]) {
      expect([bad, (await answer('Cashier', callId, bad)).status]).toEqual([bad, 400]);
    }
    expect((await answer('Cashier', callId, { answer: 'NO_ANSWER', next_date: day(-1) })).body.error).toBe('FOLLOW_UP_DATE_INVALID');
    const tried = await answer('Cashier', callId, { answer: 'NO_ANSWER', next_date: day(2), note: 'Band tha' });
    expect(tried).toMatchObject({ status: 200, body: { status: 'OPEN', version: 2, due_date: day(2), tries: 1, last_try_at: expect.any(String) } });
    expect(tried.body.assigned_to).not.toHaveProperty('available');
    expect((await answer('Cashier', callId, { answer: 'NO_ANSWER', next_date: day(0), expected_version: 2 })).body).toMatchObject({ tries: 2, due_date: day(0) });
    expect((await answer('Cashier', callId, { answer: 'WILL_ORDER', expected_version: 3 })).body).toMatchObject({ status: 'DONE', version: 4 });
    expect((await read(callId)).steps.map((row: Json) => [row.action, row.answer, row.note, row.due_date])).toEqual([
      ['MADE', null, null, day(0)], ['ANSWERED', 'NO_ANSWER', 'Band tha', day(2)], ['ANSWERED', 'NO_ANSWER', null, day(0)], ['ANSWERED', 'WILL_ORDER', null, day(0)]]);
    expect((await answer('Cashier', callId, { answer: 'NOT_NOW', expected_version: 4 })).body.error).toBe('FOLLOW_UP_CALL_CLOSED');
    let person = who;
    for (const text of ['NOT_NOW', 'WRONG_NUMBER', 'COMPLAINED']) {
      const [next] = await make([person]);
      expect((await answer('Cashier', next!.id, { answer: text })).body.status).toBe('DONE');
      person = who;
    }
    expect((await history('Manager', `&customer_id=${who.id}`)).map(row => row.answer)).toEqual(['COMPLAINED', 'WRONG_NUMBER', 'NOT_NOW', 'WILL_ORDER', 'NO_ANSWER', 'NO_ANSWER']);
  });

  it('two answers at once: one is written, the other gets the call as it is', async () => {
    const { id: callId } = await one();
    const both = await Promise.all([answer('Cashier', callId, { answer: 'NOT_NOW' }), answer('Manager', callId, { answer: 'WILL_ORDER' })]);
    expect(both.map(row => row.status).sort()).toEqual([200, 409]);
    const lost = both.find(row => row.status === 409)!;
    expect(lost.body.error).toBe('FOLLOW_UP_CALL_CHANGED');
    expect((lost.body.current ?? lost.body.details.current)).toMatchObject({ id: callId, version: 2, status: 'DONE' });
    expect((await read(callId)).steps).toHaveLength(2);
  });

  it('"asked not to be called" by a Cashier: mark, closed call and audit together', async () => {
    const { who, id: callId } = await one();
    expect((await answer('Cashier', callId, { answer: 'NO_CONTACT', note: 'Mana kiya' })).body).toMatchObject({ status: 'DONE' });
    expect((await get('Cashier', `/api/pos/customers/${who.id}`)).no_contact).toEqual({ at: expect.any(String), by_name: 'Cashier Person', via: 'CALL' });
    expect(await marks(who.id)).toEqual([{
      before_data: { no_contact_via: null, no_contact_by: null }, after_data: { no_contact_via: 'CALL', no_contact_by: id('Cashier') }, actor_id: id('Cashier') }]);
    expect(await outcome('Manager', 'POST', CALLS, body([who]), idem())).toEqual([409, 'CUSTOMERS_NOT_CALLABLE']);
    expect((await contact(who.id, false, 'Cashier')).status).toBe(403);
    expect((await contact(who.id, false)).body).toEqual({ no_contact: null, stopped_call: false });
    expect(await make([who])).toHaveLength(1);
  });

  it('a mark and a new call at the same moment never leave both', async () => {
    for (let round = 0; round < 8; round += 1) {
      const who = await customer();
      const [made, marked] = await Promise.all([send('Manager', 'POST', CALLS, body([who]), idem()), contact(who.id, true, 'Owner')]);
      expect(marked.status).toBe(200);
      expect([201, 409]).toContain(made.status);
      expect((await h.admin.query(`SELECT 1 FROM pos_follow_up_call WHERE customer_id = $1 AND status = 'OPEN'`, [who.id])).rowCount).toBe(0);
    }
  });

  it('the mark on the page: closes the open call; the same value writes nothing; nothing else of the customer changes', async () => {
    const { who, id: callId } = await one({}, { credit_allowed: true, credit_limit: '900', allergy: 'Anda' });
    const fields = ({ credit_allowed, credit_limit, blacklisted, allergy, note, name, phone }: Json) => ({ credit_allowed, credit_limit, blacklisted, allergy, note, name, phone });
    const before = fields(await get('Manager', `/api/pos/customers/${who.id}`));
    expect((await contact(who.id, true)).body).toEqual({ no_contact: { at: expect.any(String), by_name: 'Manager Person', via: 'PAGE' }, stopped_call: true });
    expect(await read(callId)).toMatchObject({ status: 'CANCELLED', version: 2 });
    expect((await contact(who.id, true)).body).toMatchObject({ stopped_call: false });
    expect(await marks(who.id)).toHaveLength(1);
    expect((await contact(who.id, false)).body.no_contact).toBeNull();
    expect((await contact(who.id, false)).status).toBe(200);
    expect((await marks(who.id)).map(row => [row.before_data.no_contact_via, row.after_data.no_contact_via])).toEqual([[null, 'PAGE'], ['PAGE', null]]);
    expect(fields(await get('Manager', `/api/pos/customers/${who.id}`))).toEqual(before);
    expect((await read(callId)).status).toBe('CANCELLED');
    expect((await contact(who.id, 'yes')).status).toBe(400);
    expect(await contact(crypto.randomUUID(), true)).toMatchObject({ status: 404, body: { error: 'CUSTOMER_NOT_FOUND' } });
  });
});

describe('AC-9: change, cancel, a person who left', () => {
  it('another person and day; same values write nothing; cancelled only with a reason', async () => {
    const { id: callId } = await one();
    const change = (extra: Json) => send('Manager', 'POST', `${CALLS}/${callId}/change`, { expected_version: 1, ...extra });
    expect((await change({ assigned_to: id('Cashier'), due_date: day(0) })).body.version).toBe(1);
    expect((await change({ assigned_to: id('Cashier2'), due_date: day(5) })).body).toMatchObject({ version: 2, due_date: day(5), assigned_to: { id: id('Cashier2') } });
    expect((await change({ due_date: day(6) })).body.error).toBe('FOLLOW_UP_CALL_CHANGED');
    for (const [extra, error] of [[{}, 'VALIDATION_ERROR'], [{ assigned_to: id('Keeper'), expected_version: 2 }, 'FOLLOW_UP_PERSON_INVALID'], [{ due_date: day(-1), expected_version: 2 }, 'FOLLOW_UP_DATE_INVALID']] as const) {
      expect([extra, (await change(extra)).body.error]).toEqual([extra, error]);
    }
    const cancel = (reason: string | undefined) => send('Manager', 'POST', `${CALLS}/${callId}/cancel`, { expected_version: 2, reason });
    for (const bad of [undefined, '', '   ']) expect((await cancel(bad)).status).toBe(400);
    expect((await cancel('Ghalat customer')).body).toMatchObject({ status: 'CANCELLED', version: 3 });
    expect((await read(callId)).steps.map((row: Json) => [row.action, row.note, row.assigned_to_name])).toEqual([
      ['MADE', null, 'Cashier Person'], ['CHANGED', null, 'Cashier2 Person'], ['CANCELLED', 'Ghalat customer', 'Cashier2 Person']]);
    expect((await change({ due_date: day(7), expected_version: 3 })).body.error).toBe('FOLLOW_UP_CALL_CLOSED');
  });

  it('a person who left stays on his call until a Manager moves, answers or cancels it', async () => {
    await h.addUser('Gone', 'CASHIER');
    const made = [await one({ assigned_to: id('Gone') }), await one({ assigned_to: id('Gone') }), await one({ assigned_to: id('Gone') })].map(row => row.id);
    await h.admin.query('UPDATE app_user SET active = false WHERE id = $1', [id('Gone')]);
    const staff = ((await get('Manager', `${CALLS}/staff`)) as Json).items.map((row: Json) => row.id);
    for (const gone of ['Gone', 'Leaver', 'Blocked', 'Keeper', 'Screen', 'Other']) expect(staff).not.toContain(id(gone));
    for (const who of ['Owner', 'Manager', 'Cashier', 'Cashier2']) expect(staff).toContain(id(who));
    for (const callId of made) expect((await read(callId)).assigned_to).toMatchObject({ id: id('Gone'), available: false });
    // His own name is not checked again when only the day changes.
    expect((await send('Manager', 'POST', `${CALLS}/${made[0]}/change`, { expected_version: 1, assigned_to: id('Gone'), due_date: day(1) })).status).toBe(200);
    expect((await send('Manager', 'POST', `${CALLS}/${made[0]}/change`, { expected_version: 2, assigned_to: id('Cashier') })).status).toBe(200);
    expect((await answer('Manager', made[1]!, { answer: 'NOT_NOW' })).status).toBe(200);
    expect((await send('Manager', 'POST', `${CALLS}/${made[2]}/cancel`, { expected_version: 1, reason: 'Chala gaya' })).status).toBe(200);
  });
});

describe('AC-8, AC-10, AC-12: who sees what, branches, pages', () => {
  it('a Cashier: only his open calls and his own answers, in every read', async () => {
    const mine = await one({ assigned_to: id('Cashier2') });
    const theirs = await one();
    const moved = await one({ assigned_to: id('Cashier2') });
    await answer('Cashier2', moved.id, { answer: 'NO_ANSWER', next_date: day(1) });
    await send('Manager', 'POST', `${CALLS}/${moved.id}/change`, { expected_version: 2, assigned_to: id('Cashier') });
    const list = await open('Cashier2');
    expect(list).toContain(mine.id);
    for (const other of [theirs.id, moved.id]) expect(list).not.toContain(other);
    for (const callId of [theirs.id, moved.id]) {
      expect(await outcome('Cashier2', 'GET', `${CALLS}/${callId}`)).toEqual([404, 'FOLLOW_UP_CALL_NOT_FOUND']);
      expect(await outcome('Cashier2', 'POST', `${CALLS}/${callId}/answer`, { expected_version: 1, answer: 'NO_CONTACT' })).toEqual([404, 'FOLLOW_UP_CALL_NOT_FOUND']);
    }
    expect((await history('Cashier2')).every(row => row.by_name === 'Cashier2 Person')).toBe(true);
    expect((await history('Cashier2')).map(row => row.call_id)).toContain(moved.id);
    const own = await get('Cashier2', `${CALLS}/summary`) as Json;
    const all = await get('Manager', `${CALLS}/summary`) as Json;
    expect(own).toEqual(await get('Manager', `${CALLS}/summary?person=${id('Cashier2')}`));
    expect(all.due_today).toBeGreaterThan(own.due_today);
    expect(own.done_today).toBe((await history('Cashier2', `&from=${day(0)}&to=${day(0)}`)).length);
    expect(all.done_today).toBeGreaterThan(own.done_today);
    // The colleague closes the call that was once his: what he wrote stays his own.
    await answer('Cashier', moved.id, { answer: 'NOT_NOW', note: 'Sirf mere liye', expected_version: 3 });
    expect(await outcome('Cashier2', 'GET', `${CALLS}/${moved.id}`)).toEqual([404, 'FOLLOW_UP_CALL_NOT_FOUND']);
    expect((await read(moved.id, 'Cashier')).steps).toHaveLength(4);
    expect((await get('Cashier2', `/api/pos/customers/${moved.who.id}/summary`)).calls).toEqual({ count: 1 });
    expect((await get('Manager', `/api/pos/customers/${moved.who.id}/summary`)).calls).toEqual({ count: 2 }); // both answers
    expect((await get('Blocked', `/api/pos/customers/${moved.who.id}/summary`)).calls).toBeNull();
    expect(await get('Cashier2', `/api/pos/customers/${mine.who.id}`)).not.toHaveProperty('open_call');
    expect((await get('Manager', `/api/pos/customers/${mine.who.id}`)).open_call).toEqual({ id: mine.id, due_date: day(0) });
    for (const url of [`${CALLS}?person=${id('Cashier')}`, `${CALLS}/summary?person=${id('Cashier')}`, `${CALLS}/history?person=${id('Cashier')}`, `${CALLS}/staff`]) {
      expect([url, await outcome('Cashier2', 'GET', url)]).toEqual([url, [403, 'FORBIDDEN']]);
    }
    expect((await send('Cashier2', 'GET', `${CALLS}?person=${id('Cashier2')}`)).status).toBe(200);
  });

  it('a Manager who becomes a Cashier: the number on the tab and its rows are the same, answers only', async () => {
    await h.addUser('Former', 'MANAGER');
    const { who, id: callId } = await one();
    await send('Former', 'POST', `${CALLS}/${callId}/cancel`, { expected_version: 1, reason: 'Ghalat' });
    const [next] = await make([who]);
    await answer('Former', next!.id, { answer: 'NOT_NOW' });
    await h.admin.query(`UPDATE app_user SET role = 'CASHIER' WHERE id = $1`, [id('Former')]);
    await h.login('Former', h.users.Former!.username);
    expect((await history('Former', `&customer_id=${who.id}`)).map(row => row.action)).toEqual(['ANSWERED']);
    expect((await get('Former', `/api/pos/customers/${who.id}/summary`)).calls).toEqual({ count: 1 });
    expect((await history('Manager', `&customer_id=${who.id}`)).map(row => row.action)).toEqual(['ANSWERED', 'CANCELLED']);
  });

  it('making, changing, cancelling and the mark: 403 for a Cashier, also with a tick; STATION and others nothing', async () => {
    const { who, id: callId } = await one();
    for (const user of ['Cashier', 'Pushed']) {
      expect([user, await outcome(user, 'POST', CALLS, body([who]), idem())]).toEqual([user, [403, 'FORBIDDEN']]);
      expect(await outcome(user, 'POST', `${CALLS}/${callId}/change`, { expected_version: 1, due_date: day(1) })).toEqual([403, 'FORBIDDEN']);
      expect(await outcome(user, 'POST', `${CALLS}/${callId}/cancel`, { expected_version: 1, reason: 'x' })).toEqual([403, 'FORBIDDEN']);
      expect((await contact(who.id, true, user)).status).toBe(403);
    }
    for (const user of ['Blocked', 'Keeper', 'Screen']) {
      for (const url of [CALLS, `${CALLS}/summary`, `${CALLS}/history`, `${CALLS}/staff`, `${CALLS}/${callId}`]) expect([user, url, (await h.call(user, 'GET', url)).statusCode]).toEqual([user, url, 403]);
      expect((await answer(user, callId, { answer: 'NOT_NOW' })).status).toBe(403);
    }
  });

  it('another branch sees and changes nothing', async () => {
    const { who, id: callId } = await one();
    expect(await open('Other')).toEqual([]);
    expect(await history('Other')).toEqual([]);
    expect(await get('Other', `${CALLS}/summary`)).toEqual({ due_today: 0, overdue: 0, later: 0, done_today: 0 });
    expect(await outcome('Other', 'GET', `${CALLS}/${callId}`)).toEqual([404, 'FOLLOW_UP_CALL_NOT_FOUND']);
    for (const text of ['NOT_NOW', 'NO_CONTACT']) expect((await answer('Other', callId, { answer: text })).status).toBe(404);
    expect((await contact(who.id, true, 'Other')).status).toBe(404);
    expect(await outcome('Other', 'POST', CALLS, body([who], { assigned_to: id('Other') }), idem())).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect((await read(callId)).version).toBe(1);
  });

  it('due, late and later; pages without a gap or a double when many calls have one day', async () => {
    const [today, past, future] = [await one(), await one(), await one({ due_date: day(3) })];
    await late(past.id, day(-2));
    // The latest first; the others by customer: this file makes more due calls than one page holds.
    expect((await open('Manager', '&view=DUE'))[0]).toBe(past.id);
    for (const [row, due, later] of [[past, 1, 0], [today, 1, 0], [future, 0, 1]] as const) {
      expect([await open('Manager', `&view=DUE&customer_id=${row.who.id}`), await open('Manager', `&view=LATER&customer_id=${row.who.id}`)].map(ids => ids.length)).toEqual([due, later]);
    }
    expect(await read(past.id)).toMatchObject({ overdue: true });
    const counts = await get('Manager', `${CALLS}/summary`) as Json;
    const everything = async (url: string) => {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const response = await h.ok('Manager', 'GET', `${url}limit=7${cursor ? `&cursor=${cursor}` : ''}`);
        ids.push(...(response.json() as Json[]).map(row => row.id as string));
        cursor = response.headers['x-next-cursor'] as string | undefined;
      } while (cursor);
      return ids;
    };
    const all = await everything(`${CALLS}?`);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(counts.due_today + counts.overdue + counts.later);
    const answered = await everything(`${CALLS}/history?from=${day(0)}&to=${day(0)}&`);
    expect(new Set(answered).size).toBe(answered.length);
    expect(answered).toHaveLength(counts.done_today);
    expect(await everything(`${CALLS}/history?from=${day(-3)}&to=${day(-1)}&`)).toEqual([]);
    expect(await outcome('Manager', 'GET', `${CALLS}/history?from=${day(0)}`)).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('AC-11, AC-15: the customer lists; nothing at the Counter', () => {
  it('open, mark and last answer only with ?list, figures and the right', async () => {
    const who = await customer('Listed one', { credit_allowed: true, credit_limit: '5000' });
    await h.ok('Manager', 'POST', `/api/pos/customers/${who.id}/opening-balance`, { amount: '500', note: 'Old book' });
    const rowOf = async (user: string, query: string) => (await get(user, `/api/pos/customers?search=Listed${query}`) as Json[]).find(row => row.id === who.id)!;
    const LIST = '&list=CREDIT&figures=true';
    expect((await rowOf('Manager', LIST)).follow_up).toEqual({ open: false, no_contact: false, last: null });
    const [first] = await make([who]);
    expect((await rowOf('Manager', LIST)).follow_up).toEqual({ open: true, no_contact: false, last: null });
    await answer('Cashier', first!.id, { answer: 'NOT_NOW' });
    const [second] = await make([who]);
    await answer('Cashier', second!.id, { answer: 'NO_CONTACT' });
    expect((await rowOf('Manager', LIST)).follow_up).toEqual({ open: false, no_contact: true, last: { at: expect.any(String), answer: 'NO_CONTACT' } });
    for (const [user, query] of [['Cashier', LIST], ['Manager', '&figures=true'], ['Manager', '&list=CREDIT'], ['Manager', '']] as const) {
      expect([user, query, 'follow_up' in await rowOf(user, query)]).toEqual([user, query, false]);
    }
    const seen = (await get('Cashier', `/api/pos/customers/lookup?q=${who.phone}`)).items[0];
    for (const field of ['no_contact', 'open_call', 'follow_up']) expect(seen).not.toHaveProperty(field);
  });
});

describe('AC-13: the database itself, and the way back (last)', () => {
  it('a step never changes, a closed call never opens, a call never goes without its step', async () => {
    const { id: callId } = await one();
    await answer('Cashier', callId, { answer: 'NOT_NOW' });
    const refused = async (sql: string) => expect(h.admin.query(sql, [callId]), sql).rejects.toThrow();
    await refused(`UPDATE pos_follow_up_event SET note = 'x' WHERE call_id = $1`);
    await refused(`DELETE FROM pos_follow_up_event WHERE call_id = $1`);
    await refused(`UPDATE pos_follow_up_call SET status = 'OPEN', version = version + 1 WHERE id = $1`);
    const fresh = await one();
    await expect(h.admin.query('UPDATE pos_follow_up_call SET version = version + 1 WHERE id = $1', [fresh.id])).rejects.toThrow(/has no step/);
  });

  it('Down refuses with a call, a mark or a setting, and changes nothing; without them Down and Up', async () => {
    const url = process.env.TEST_DATABASE_URL!;
    const shape = async () => (await h.admin.query(`SELECT string_agg(table_name || '.' || column_name, ',' ORDER BY table_name, column_name) AS c
      FROM information_schema.columns WHERE table_schema = $1 AND column_name <> 'special_date' AND (table_name LIKE 'pos_follow_up%' OR column_name LIKE 'no_contact%')`, [h.schema])).rows[0].c;
    const before = await shape();
    await runAuthoritativeMigrateDownTo(url, h.schema, '202612310760_pos_follow_up_call');
    const down = () => runAuthoritativeMigrateDown(url, h.schema);
    const owner = async (...statements: string[]) => {
      const client = await h.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL session_replication_role = replica');
        for (const statement of statements) await client.query(statement);
        await client.query('COMMIT');
      } finally { client.release(); }
    };
    await expect(down()).rejects.toThrow(/Rollback of CRM-3 refused/);
    await owner('DELETE FROM pos_follow_up_event', 'DELETE FROM pos_follow_up_call');
    await expect(down()).rejects.toThrow(/Rollback of CRM-3 refused/);
    await owner('UPDATE pos_customer SET no_contact_via = NULL, no_contact_by = NULL, no_contact_at = NULL');
    await expect(down()).rejects.toThrow(/Rollback of CRM-3 refused/);
    expect(await shape()).toBe(before);
    await h.admin.query(`DELETE FROM user_permission_override WHERE permission_code LIKE 'crm.%'`);
    await down();
    expect(await shape()).toBeNull();
    await runAuthoritativeMigrate(url, h.schema);
    expect(await shape()).toBe(before);
  }, 120_000);
});
