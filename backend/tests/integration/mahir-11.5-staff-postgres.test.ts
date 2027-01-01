import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { karachiToday } from '../../src/platform/text/karachi-date.js';
import { createHarness, uniq, type Method } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 3 to 9): the staff record through the API, on the runtime
 * role: every row of section 8, each `done` value, the rights of every role, the acceptance lines 1 to 9.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const h = createHarness('mahir115api');
const f = pos3(h);
let m: Menu;
const today = karachiToday();
const yesterday = karachiToday(new Date(Date.now() - 86_400_000));
const tomorrow = karachiToday(new Date(Date.now() + 86_400_000));
const id = (who: string) => h.users[who]!.id;
let position: Record<string, string> = {};

const send = (who: string, method: Method, url: string, body?: unknown) => h.call(who, method, url, body, method === 'POST' ? { 'idempotency-key': key() } : {});
const answer = async (who: string, method: Method, url: string, body?: unknown) => { const r = await send(who, method, url, body); return [r.statusCode, r.json().error]; };
async function add(who: string, values: Json = {}): Promise<Json> {
  const response = await send(who, 'POST', '/api/staff', { name: uniq('Person'), position_id: position.Helper, ...values });
  if (response.statusCode !== 201) throw new Error(`add: ${response.statusCode} ${response.body}`);
  return response.json();
}
const get = async (who: string, staff: string) => (await h.ok(who, 'GET', `/api/staff/${staff}`)).json() as Json;
const list = async (who: string, query = '') => (await h.ok(who, 'GET', `/api/staff${query}`)).json() as Json[];
const leave = (who: string, staff: Json, left_on = today) => send(who, 'POST', `/api/staff/${staff.id}/leave`, { version: staff.version, left_on });
const back = (who: string, staff: Json) => send(who, 'POST', `/api/staff/${staff.id}/back`, { version: staff.version });
const rider = async (name = uniq('Rider')) => (await h.ok('Manager', 'POST', '/api/pos/riders', { name, phone: '0300 1112223' })).json() as Json;
const waiter = async (name = uniq('Waiter')) => (await h.ok('Manager', 'POST', '/api/pos/waiters', { name })).json() as Json;
const riderRow = async (rid: string) => ((await h.ok('Manager', 'GET', '/api/pos/riders')).json() as Json[]).find(r => r.id === rid)!;
const waiterRow = async (wid: string) => ((await h.ok('Manager', 'GET', '/api/pos/waiters?limit=500')).json() as Json[]).find(w => w.id === wid)!;
const login = async (label: string, role: string, extra: Parameters<typeof h.addUser>[2] = {}) => { const name = `${label}${randomUUID().slice(0, 6)}`; await h.addUser(name, role, extra); return name; };
const alive = async (who: string) => (await h.call(who, 'GET', '/api/auth/me')).statusCode;
const audits = () => h.count('SELECT count(*) AS n FROM staff_audit');
const notices = async (staff: string) => {
  await f.drainOutbox();
  return (await h.admin.query('SELECT n.*, u.role FROM notification n JOIN app_user u ON u.id = n.recipient_user_id WHERE n.entity_type = $1 AND n.entity_id = $2 ORDER BY u.username', ['STAFF', staff])).rows as Json[];
};
/** Rider with `n` orders out (Rs 850 each) and the change he took. */
async function out(rid: string, n: number, change: string) {
  const orders = [];
  for (let i = 0; i < n; i += 1) orders.push((await f.send('Cashier', f.delivery(f.burger(), '850.00'))).id as string);
  const slip = (await h.ok('Cashier', 'POST', `/api/pos/riders/${rid}/handovers`, { order_ids: orders, change_amount: change, confirm_not_ready: true }, 201, { 'idempotency-key': key() })).json().slip as Json;
  return { orders, slip };
}
async function settle(rid: string) {
  const now = (await h.ok('Cashier', 'GET', `/api/pos/riders/${rid}/outstanding`)).json() as Json;
  return h.call('Cashier', 'POST', `/api/pos/riders/${rid}/receipts`, {
    handovers: now.handovers.map((x: Json) => ({ handover_id: x.id })), change_slip_ids: now.change.map((x: Json) => x.slip_id), expected_total: now.rider.outstanding,
  }, { 'idempotency-key': key() });
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Manager2', 'MANAGER');
  await h.addUser('Owner2', 'OWNER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('OtherOwner', 'OWNER', { branch: 'branch-two' });
  await h.addUser('OtherManager', 'MANAGER', { branch: 'branch-two' });
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '5000');
  position = Object.fromEntries(((await h.ok('Manager', 'GET', '/api/staff/positions')).json() as Json[]).map(p => [p.name, p.id]));
}, 300_000);
afterAll(() => h.tearDown());

describe('who may (contract 4; acceptance 8)', () => {
  it('every other login and a custom role: 403 on every route, nothing offered', async () => {
    const name = uniq('Role');
    const custom = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name, base_role: 'CASHIER', permissions: [] })).json().role_list.find((r: Json) => r.name === name) as Json;
    const own = await login('Custom', 'CASHIER');
    await h.ok('Owner', 'PATCH', `/api/users/${id(own)}`, { custom_role_id: custom.key });
    const kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).json() as Json;
    const people = ['Cashier', own, await login('Store', 'STORE_KEEPER'), await login('Account', 'ACCOUNTANT'), await login('Kitchen', 'KITCHEN', { kitchen: kitchen.id }),
      await login('Screen', 'STATION', { department: m.pizzaDept })];
    const staff = await add('Manager');
    const routes: [Method, string, unknown?][] = [['GET', '/api/staff'], ['GET', '/api/staff.csv'], ['GET', '/api/staff/choices'], ['GET', `/api/staff/${staff.id}`], ['GET', '/api/staff/positions'],
      ['POST', '/api/staff', { name: 'X', position_id: position.Guard }], ['PATCH', `/api/staff/${staff.id}`, { version: 1, name: 'X' }], ['POST', `/api/staff/${staff.id}/leave`, { version: 1, left_on: today }],
      ['POST', `/api/staff/${staff.id}/back`, { version: 1 }], ['POST', '/api/staff/positions', { name: 'X' }], ['PATCH', `/api/staff/positions/${position.Guard}`, { active: false }]];
    for (const who of people) for (const [method, url, body] of routes) expect({ who, url, status: (await send(who, method, url, body)).statusCode }).toEqual({ who, url, status: 403 });
    expect((await h.app.inject({ method: 'GET', url: '/api/staff' })).statusCode).toBe(401);
    expect((await get('Manager', staff.id)).version).toBe(1);
  });

  it('staff.view alone reads and is offered nothing; without both the Manager is out', async () => {
    const viewer = await login('Viewer', 'MANAGER', { overrides: [['staff.manage', 'DENY']] });
    await rider();
    expect((await list(viewer)).length).toBeGreaterThan(0);
    expect((await h.ok(viewer, 'GET', '/api/staff/choices')).json()).toMatchObject({ entries: [], other_logins: [] });
    expect(await answer(viewer, 'POST', '/api/staff', { name: 'X', position_id: position.Guard })).toEqual([403, 'FORBIDDEN']);
    const nobody = await login('Nobody', 'MANAGER', { overrides: [['staff.manage', 'DENY'], ['staff.view', 'DENY']] });
    expect(await answer(nobody, 'GET', '/api/staff')).toEqual([403, 'FORBIDDEN']);
  });

  it('branches are apart: another branch reads and writes nothing of this one', async () => {
    const staff = await add('Manager', { phone: '0300-7770001' });
    expect(await list('OtherManager')).toEqual([]);
    for (const [method, url, body] of [['GET', `/api/staff/${staff.id}`], ['PATCH', `/api/staff/${staff.id}`, { version: 1, name: 'X' }], ['POST', `/api/staff/${staff.id}/leave`, { version: 1, left_on: today }],
      ['POST', `/api/staff/${staff.id}/back`, { version: 1 }]] as [Method, string, unknown?][]) expect(await answer('OtherManager', method, url, body)).toEqual([404, 'STAFF_NOT_FOUND']);
    expect(await answer('Manager', 'GET', '/api/staff/not-an-id')).toEqual([404, 'STAFF_NOT_FOUND']);
    expect(await answer('OtherManager', 'PATCH', `/api/staff/positions/${position.Guard}`, { active: false })).toEqual([404, 'STAFF_POSITION_NOT_FOUND']);
    const theirs = ((await h.ok('OtherManager', 'GET', '/api/staff/positions')).json() as Json[]);
    expect(theirs).toHaveLength(11);
    const mine = await rider();
    const w = await waiter();
    const base = { name: uniq('Far'), position_id: theirs[0]!.id };
    expect(await answer('OtherManager', 'POST', '/api/staff', { ...base, position_id: position.Guard })).toEqual([409, 'STAFF_POSITION_CLOSED']);
    expect(await answer('OtherManager', 'POST', '/api/staff', { ...base, rider: mine.id })).toEqual([404, 'POS_RIDER_NOT_FOUND']);
    expect(await answer('OtherManager', 'POST', '/api/staff', { ...base, waiter: w.id })).toEqual([404, 'POS_WAITER_NOT_FOUND']);
    expect(await answer('OtherOwner', 'POST', '/api/staff', { ...base, login_id: id('Cashier') })).toEqual([400, 'STAFF_LOGIN_INVALID']);
    // The same person and number may work in both branches.
    expect((await send('OtherManager', 'POST', '/api/staff', { ...base, name: staff.name, phone: '0300-7770001' })).statusCode).toBe(201);
    const choices = (await h.ok('OtherOwner', 'GET', '/api/staff/choices')).json() as Json;
    expect(choices.entries.map((e: Json) => e.name)).toEqual(['OtherManager Person']);
    expect(await notices(staff.id)).toEqual([]);
  });
});

describe('add and change', () => {
  it('a cook without a link, without phone and date: added, changed, left and back (acceptance 1)', async () => {
    const staff = await add('Manager', { name: 'Imran Shah', position_id: position.Cook });
    expect(staff).toMatchObject({ phone: null, joined_on: null, department: null, note: null, left_on: null, version: 1, login: null, rider: null, waiter: null, still_open: [], position: { name: 'Cook' } });
    const changed = (await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, department: 'counter', phone: '0300-0000104', joined_on: '2025-10-20', note: 'Shaam ki shift' })).json();
    expect(changed).toMatchObject({ version: 2, department: 'Counter', phone: '0300-0000104', joined_on: '2025-10-20', note: 'Shaam ki shift' });
    const same = (await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 2, phone: '0300-0000104' })).json();
    expect(same.version).toBe(2);
    expect((await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 2, phone: null, joined_on: null, note: null, department: null })).json()).toMatchObject({ version: 3, phone: null, joined_on: null, note: null, department: null });
    const left = await leave('Manager', { ...staff, version: 3 }, yesterday);
    expect(left.json()).toMatchObject({ staff: { left_on: yesterday, still_open: [] }, done: { login: null, rider: null, waiter: null } });
    expect((await list('Manager')).some(s => s.id === staff.id)).toBe(false);
    expect((await list('Manager', '?state=left')).some(s => s.id === staff.id)).toBe(true);
    const returned = await back('Manager', left.json().staff);
    expect(returned.json()).toMatchObject({ staff: { left_on: null }, done: { login: null, rider: null, waiter: null } });
  });

  it('dates: today or earlier, left not before joined, the leaving date only of someone who left', async () => {
    expect(await answer('Manager', 'POST', '/api/staff', { name: uniq('Late'), position_id: position.Guard, joined_on: tomorrow })).toEqual([400, 'STAFF_DATE_FUTURE']);
    const staff = await add('Manager', { joined_on: yesterday });
    expect(await answer('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, left_on: today })).toEqual([400, 'VALIDATION_ERROR']);
    expect((await leave('Manager', staff, tomorrow)).json().error).toBe('STAFF_DATE_FUTURE');
    expect((await leave('Manager', staff, '2020-01-01')).json().error).toBe('STAFF_DATE_ORDER');
    const left = (await leave('Manager', staff, today)).json().staff;
    expect((await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: left.version, left_on: yesterday })).json().left_on).toBe(yesterday);
    expect(await answer('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: left.version + 1, joined_on: today })).toEqual([400, 'STAFF_DATE_ORDER']);
  });

  it('the same person twice: by phone or name 409 with the people; confirmed it is saved; two at once: one of them', async () => {
    const first = await add('Manager', { name: uniq('Ahmed'), phone: '0300-5550001' });
    const twice = await send('Manager', 'POST', '/api/staff', { name: 'Brother', phone: '+92 300 5550001', position_id: position.Guard });
    expect([twice.statusCode, twice.json().error, twice.json().staff.map((s: Json) => s.id)]).toEqual([409, 'STAFF_LOOKS_SAME', [first.id]]);
    expect(await answer('Manager', 'POST', '/api/staff', { name: first.name.toUpperCase(), position_id: position.Guard })).toEqual([409, 'STAFF_LOOKS_SAME']);
    await add('Manager', { name: uniq('Brother'), phone: '+92 300 5550001', confirm_same: true });
    // Someone who left is found too, so that he is taken back instead.
    const gone = (await leave('Manager', first)).json().staff;
    const again = await send('Manager', 'POST', '/api/staff', { name: first.name, position_id: position.Guard });
    expect(again.json().staff).toMatchObject([{ id: first.id, left_on: gone.left_on }]);
    const name = uniq('Race');
    const both = await Promise.all(['Manager', 'Owner'].map(who => send(who, 'POST', '/api/staff', { name, position_id: position.Guard })));
    expect(both.map(r => r.statusCode).sort()).toEqual([201, 409]);
  });

  it('pressed twice: the same Idempotency-Key gives the same record; another body with it is refused', async () => {
    const body = { name: uniq('Once'), position_id: position.Guard, rider: 'NEW', phone: '0300-5550002' };
    const headers = { 'idempotency-key': key() };
    const answers = await Promise.all([1, 2, 3].map(() => h.call('Manager', 'POST', '/api/staff', body, headers)));
    expect(answers.map(r => r.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(answers.map(r => r.json().id)).size).toBe(1);
    expect(answers.filter(r => r.headers['idempotent-replay'] === 'true')).toHaveLength(2);
    expect((await h.call('Manager', 'POST', '/api/staff', { ...body, note: 'x' }, headers)).json().error).toBe('IDEMPOTENCY_CONFLICT');
    expect((await h.call('Manager', 'POST', '/api/staff', body)).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('two people at once: the second gets STAFF_CHANGED with the record of now', async () => {
    const staff = await add('Manager');
    const both = await Promise.all([h.call('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, note: 'Pehla' }), h.call('Owner', 'PATCH', `/api/staff/${staff.id}`, { version: 1, note: 'Doosra' })]);
    expect(both.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const [won, lost] = both[0]!.statusCode === 200 ? both : [both[1]!, both[0]!];
    expect(lost!.json()).toMatchObject({ error: 'STAFF_CHANGED', staff: { id: staff.id, version: 2, note: won!.json().note } });
    expect((await leave('Manager', staff)).json().error).toBe('STAFF_CHANGED');
  });

  it('positions: added, renamed, closed; one name once; a closed one keeps its people and cannot be chosen', async () => {
    const made = (await h.ok('Manager', 'POST', '/api/staff/positions', { name: 'Driver' })).json();
    expect(made).toMatchObject({ name: 'Driver', active: true, staff_count: 0 });
    expect(await answer('Manager', 'POST', '/api/staff/positions', { name: ' driver ' })).toEqual([409, 'DUPLICATE_POSITION_NAME']);
    expect(await answer('Manager', 'PATCH', `/api/staff/positions/${made.id}`, { name: 'GUARD' })).toEqual([409, 'DUPLICATE_POSITION_NAME']);
    const staff = await add('Manager', { position_id: made.id });
    expect((await h.ok('Owner', 'PATCH', `/api/staff/positions/${made.id}`, { name: 'Van driver', active: false })).json()).toMatchObject({ name: 'Van driver', active: false, staff_count: 1 });
    expect((await get('Manager', staff.id)).position.name).toBe('Van driver');
    expect((await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, note: 'Theek' })).json().version).toBe(2);
    expect(await answer('Manager', 'POST', '/api/staff', { name: uniq('P'), position_id: made.id })).toEqual([409, 'STAFF_POSITION_CLOSED']);
    const choices = (await h.ok('Manager', 'GET', '/api/staff/choices')).json() as Json;
    expect(choices.positions.map((p: Json) => p.name)).not.toContain('Van driver');
    expect(choices.closed_positions.map((p: Json) => p.name)).toEqual(['Van driver']);
    // At work only.
    await leave('Manager', { ...staff, version: 2 });
    expect(((await h.ok('Manager', 'GET', '/api/staff/positions')).json() as Json[]).find(p => p.id === made.id)!.staff_count).toBe(0);
  });
});

describe('links (PKQ-386)', () => {
  it('each entry is offered until it is in a record, then never again (acceptance 7); kitchen and Owner logins only in the form; no username anywhere', async () => {
    const [r, w, who] = [await rider(), await waiter(), await login('Till', 'CASHIER')];
    const offered = async (as: string) => (await h.ok(as, 'GET', '/api/staff/choices')).json() as Json;
    const ids = (choices: Json) => choices.entries.map((e: Json) => e.id);
    expect(ids(await offered('Owner'))).toEqual(expect.arrayContaining([r.id, w.id, id(who)]));
    const forManager = await offered('Manager');
    expect(ids(forManager)).toEqual(expect.arrayContaining([r.id, w.id]));
    expect([...forManager.entries, ...forManager.other_logins].some((e: Json) => e.kind === 'LOGIN')).toBe(false);
    const all = await offered('Owner');
    expect(all.other_logins.map((e: Json) => e.role_label)).toEqual(expect.arrayContaining(['Owner', 'Kitchen']));
    expect(all.entries.map((e: Json) => e.role_label)).not.toContain('Department screen');
    expect(all.departments).toEqual(expect.arrayContaining(['Counter', 'Delivery', 'Dine-in hall', 'Main store']));
    const staff = await add('Owner', { login_id: id(who), rider: r.id, waiter: w.id });
    expect(staff).toMatchObject({ login: { id: id(who), role_label: 'Cashier', active: true }, rider: { id: r.id, active: true, phone: '0300 1112223', out_orders: 0 }, waiter: { id: w.id, active: true } });
    const seen = `${JSON.stringify(all)}${JSON.stringify(staff)}${JSON.stringify(await list('Owner'))}${(await h.ok('Owner', 'GET', '/api/staff.csv')).body}`;
    for (const user of Object.values(h.users)) expect(seen).not.toContain(user.username);
    expect(seen).not.toMatch(/password|scrypt|argon/i);
    for (const rid of [r.id, w.id, id(who)]) expect(ids(await offered('Owner'))).not.toContain(rid);
    await leave('Owner', staff);
    await h.ok('Manager', 'PATCH', `/api/pos/riders/${r.id}`, { active: true });
    expect(ids(await offered('Owner'))).not.toContain(r.id);
    const taken = await send('Manager', 'POST', '/api/staff', { name: uniq('T'), position_id: position.Rider, rider: r.id });
    expect(taken.json()).toMatchObject({ error: 'STAFF_LINK_TAKEN', staff: { id: staff.id } });
  });

  it('a login is linked and taken off by the Owner only; never a department screen', async () => {
    const who = await login('Desk', 'CASHIER');
    const staff = await add('Manager');
    expect(await answer('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, login_id: id(who) })).toEqual([403, 'STAFF_LOGIN_OWNER_ONLY']);
    expect(await answer('Owner', 'PATCH', `/api/staff/${staff.id}`, { version: 1, login_id: randomUUID() })).toEqual([400, 'STAFF_LOGIN_INVALID']);
    const screen = await login('Scr', 'STATION', { department: m.pizzaDept });
    expect(await answer('Owner', 'PATCH', `/api/staff/${staff.id}`, { version: 1, login_id: id(screen) })).toEqual([400, 'STAFF_LOGIN_INVALID']);
    await h.ok('Owner', 'PATCH', `/api/staff/${staff.id}`, { version: 1, login_id: id(who) });
    expect(await answer('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 2, login_id: null })).toEqual([403, 'STAFF_LOGIN_OWNER_ONLY']);
    // Sent back unchanged by a Manager's form: nothing about the login.
    expect((await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 2, login_id: id(who), note: 'Ok' })).json().login.id).toBe(id(who));
    expect((await h.ok('Owner', 'PATCH', `/api/staff/${staff.id}`, { version: 3, login_id: null })).json().login).toBeNull();
  });

  it('two people take the same rider in at once: one record, the other is told whose he is', async () => {
    const r = await rider();
    const both = await Promise.all(['Manager', 'Owner'].map(who => send(who, 'POST', '/api/staff', { name: uniq('Two'), position_id: position.Rider, rider: r.id })));
    expect(both.map(x => x.statusCode).sort()).toEqual([201, 409]);
    expect(both.find(x => x.statusCode === 409)!.json().error).toBe('STAFF_LINK_TAKEN');
    const [a, b] = [await add('Manager'), await add('Manager')];
    const w = await waiter();
    const patches = await Promise.all([a, b].map(s => h.call('Manager', 'PATCH', `/api/staff/${s.id}`, { version: 1, waiter: w.id })));
    expect(patches.map(x => x.statusCode).sort()).toEqual([200, 409]);
    expect(patches.find(x => x.statusCode === 409)!.json()).toMatchObject({ error: 'STAFF_LINK_TAKEN', staff: { waiter: { id: w.id } } });
  });

  it('"NEW" makes the rider and the waiter with POS\'s own rules, audit and live row; a taken name leaves nothing behind', async () => {
    const name = uniq('Naya');
    const staff = await add('Manager', { name, phone: '0300-4440001', rider: 'NEW', waiter: 'NEW' });
    expect(await riderRow(staff.rider.id)).toMatchObject({ name, phone: '0300-4440001', active: true });
    expect(await waiterRow(staff.waiter.id)).toMatchObject({ name, active: true });
    expect(await h.count(`SELECT count(*) AS n FROM pos_money_audit WHERE entity_id = $1 AND action = 'CREATE'`, [staff.rider.id])).toBe(1);
    expect(await h.count(`SELECT count(*) AS n FROM data_change WHERE entity_id = $1`, [staff.rider.id])).toBe(1);
    const taken = await rider();
    const free = uniq('Free');
    const [people, waiters, before] = [await h.count('SELECT count(*) AS n FROM staff_member'), await h.count('SELECT count(*) AS n FROM pos_waiter'), await audits()];
    const clash = await send('Manager', 'POST', '/api/staff', { name: taken.name, phone: '0300-4440002', position_id: position.Rider, rider: 'NEW', waiter: 'NEW' });
    expect([clash.statusCode, clash.json().error, clash.json().rider.id]).toEqual([409, 'DUPLICATE_RIDER_NAME', taken.id]);
    expect([await h.count('SELECT count(*) AS n FROM staff_member'), await h.count('SELECT count(*) AS n FROM pos_waiter'), await audits()]).toEqual([people, waiters, before]);
    const w = await waiter();
    expect((await send('Manager', 'POST', '/api/staff', { name: w.name, position_id: position.Waiter, waiter: 'NEW' })).json()).toMatchObject({ error: 'DUPLICATE_WAITER_NAME', existing_id: w.id });
    // The rider's own rule: he needs a phone; the staff record does not.
    const noPhone = await send('Manager', 'POST', '/api/staff', { name: free, position_id: position.Rider, rider: 'NEW' });
    expect([noPhone.statusCode, noPhone.json().issues[0].path]).toEqual([400, ['phone']]);
    expect((await add('Manager', { name: free, position_id: position.Waiter, waiter: 'NEW' })).phone).toBeNull();
    // Copied once: a later change of the person does not touch the rider.
    await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, phone: '0300-4440009' });
    expect(await get('Manager', staff.id)).toMatchObject({ phone: '0300-4440009', rider: { phone: '0300-4440001' } });
  });

  it('"NEW" with the same name twice at the same moment: one rider, a clean answer for the other', async () => {
    const name = uniq('Zor');
    const people = [await add('Manager', { phone: '0300-4441111' }), await add('Manager', { phone: '0300-4442222' })];
    for (const [i, s] of people.entries()) await h.ok('Manager', 'PATCH', `/api/staff/${s.id}`, { version: 1, name, note: `n${i}` });
    const both = await Promise.all(people.map(s => h.call('Manager', 'PATCH', `/api/staff/${s.id}`, { version: 2, rider: 'NEW' })));
    expect(both.map(x => x.statusCode).sort()).toEqual([200, 409]);
    expect(both.find(x => x.statusCode === 409)!.json().error).toBe('DUPLICATE_RIDER_NAME');
  });

  it('without pos.rider.manage or pos.setup the Manager neither links, makes nor switches; without pos.rider.view no figures', async () => {
    const plain = await login('Plain', 'MANAGER', { overrides: [['pos.rider.manage', 'DENY'], ['pos.setup', 'DENY']] });
    const blind = await login('Blind', 'MANAGER', { overrides: ['pos.rider.view', 'pos.rider.manage', 'pos.delivery.handover', 'pos.rider.receive', 'pos.rider.alert', 'pos.rider.writeoff'].map(c => [c, 'DENY'] as [string, 'DENY']) });
    const [r, w] = [await rider(), await waiter()];
    const base = { name: uniq('N'), phone: '0300-3330001', position_id: position.Rider };
    for (const link of [{ rider: r.id }, { rider: 'NEW' }, { waiter: w.id }, { waiter: 'NEW' }]) expect(await answer(plain, 'POST', '/api/staff', { ...base, ...link })).toEqual([403, 'FORBIDDEN']);
    expect((await h.ok(plain, 'GET', '/api/staff/choices')).json().entries).toEqual([]);
    const staff = await add('Manager', { rider: r.id });
    const serving = await add('Manager', { waiter: w.id });
    expect((await leave(plain, staff)).json().error).toBe('FORBIDDEN');
    expect((await leave(plain, serving)).json().error).toBe('FORBIDDEN');
    expect([(await riderRow(r.id)).active, (await waiterRow(w.id)).active, (await get('Manager', staff.id)).left_on]).toEqual([true, true, null]);
    expect((await get(blind, staff.id)).rider).toEqual({ id: r.id, name: r.name, active: true });
  });
});

describe('"Kaam chhor diya" and "Wapas kaam par" (PKQ-387)', () => {
  it('Owner: login off, every device out at once, its phone alerts end; rider and waiter off; old records untouched (acceptance 2, 5, 6)', async () => {
    const who = await login('Ali', 'CASHIER');
    const first = h.users[who]!;
    const second = await h.login(`${who}-2`, first.username);
    await h.admin.query(`INSERT INTO push_subscription (id, user_id, session_id, endpoint, p256dh, auth_secret)
      SELECT $1, s.user_id, s.id, $5, $3, $4 FROM user_session s WHERE s.user_id = $2 ORDER BY s.created_at LIMIT 1`,
    [randomUUID(), first.id, 'A'.repeat(87), 'B'.repeat(22), `https://push.stub.test/${randomUUID()}`]);
    const stream = await h.openStream(second.token, null);
    const [r, w] = [await rider(), await waiter()];
    const staff = await add('Owner', { login_id: first.id, rider: r.id, waiter: w.id });
    expect([await alive(who), await alive(`${who}-2`)]).toEqual([200, 200]);
    const left = await leave('Owner', staff);
    expect([left.statusCode, left.json().done, left.json().staff.still_open]).toEqual([200, { login: 'OFF', rider: 'OFF', waiter: 'OFF' }, []]);
    expect([await alive(who), await alive(`${who}-2`)]).toEqual([401, 401]);
    const until = Date.now() + 5000;
    while (!stream.ended() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
    expect(stream.ended()).toBe(true);
    expect((await h.admin.query('SELECT DISTINCT revoked_reason FROM user_session WHERE user_id = $1', [first.id])).rows).toEqual([{ revoked_reason: 'USER_DEACTIVATED' }]);
    expect((await h.admin.query('SELECT disabled_reason FROM push_subscription WHERE user_id = $1', [first.id])).rows).toEqual([{ disabled_reason: 'USER_DEACTIVATED' }]);
    expect(await h.count(`SELECT count(*) AS n FROM identity_audit WHERE target_user_id = $1 AND event_type = 'USER_UPDATED' AND actor_user_id = $2`, [first.id, id('Owner')])).toBe(1);
    expect([(await riderRow(r.id)).active, (await waiterRow(w.id)).active]).toEqual([false, false]);
    expect((await riderRow(r.id)).name).toBe(r.name);
    expect(await notices(staff.id)).toEqual([]);
    // Pressed again: nothing written, every entry is as it should be.
    const before = await audits();
    const again = await leave('Owner', staff);
    expect([again.statusCode, again.json().done]).toEqual([200, { login: 'ALREADY', rider: 'ALREADY', waiter: 'ALREADY' }]);
    expect(await audits()).toBe(before);
    // Back: rider and waiter on, the login stays off until the Owner opens it on the Users screen.
    const returned = await back('Owner', left.json().staff);
    expect(returned.json()).toMatchObject({ staff: { left_on: null, login: { active: false } }, done: { login: null, rider: 'ON', waiter: 'ON' } });
    expect((await h.call(who, 'GET', '/api/auth/me')).statusCode).toBe(401);
    await h.ok('Owner', 'PATCH', `/api/users/${first.id}`, { active: true });
    await h.login(who, first.username);
    expect(await alive(who)).toBe(200);
    expect((await back('Owner', returned.json().staff)).json().done).toEqual({ login: 'ALREADY', rider: 'ALREADY', waiter: 'ALREADY' });
  });

  it('Manager: the login works on, every active Owner is told once and nobody else, the mark goes when the login is off (acceptance 3)', async () => {
    const who = await login('Bilal', 'CASHIER');
    const gone = await login('OldOwner', 'OWNER');
    await h.ok('Owner', 'PATCH', `/api/users/${id(gone)}`, { active: false });
    const staff = await add('Owner', { name: 'Ali Raza', phone: '0300-0000101', login_id: id(who) });
    const left = await leave('Manager', staff);
    expect(left.json()).toMatchObject({ done: { login: 'OWNER_NOTIFIED', rider: null, waiter: null }, staff: { still_open: ['LOGIN'], left_on: today } });
    expect(await alive(who)).toBe(200);
    await leave('Manager', staff);
    const told = await notices(staff.id);
    expect(told.map(n => n.recipient_user_id).sort()).toEqual([id('Owner'), id('Owner2')].sort());
    const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${today}T00:00:00Z`));
    expect(told[0]).toMatchObject({ title: 'Ali Raza chhor gaya, login band karein', body: `Manager ne likha, ${date}`, link: `/admin/staff?open=${staff.id}`, kind: 'INFO',
      payload: { staff_id: staff.id, name: 'Ali Raza', by_name: 'Manager Person', left_on: today } });
    const facts = (await h.admin.query(`SELECT facts FROM outbox_event WHERE entity_type = 'STAFF' AND entity_id = $1`, [staff.id])).rows;
    expect(facts).toHaveLength(1);
    expect(JSON.stringify([told, facts])).not.toMatch(/0300-0000101/);
    expect(JSON.stringify([told, facts])).not.toContain(h.users[who]!.username);
    expect((await list('Owner', '?state=left')).find(s => s.id === staff.id)!.still_open).toEqual(['LOGIN']);
    // Also in the view everybody opens, before all who are at work.
    const shown = await list('Owner');
    expect(shown[0]).toMatchObject({ id: staff.id, still_open: ['LOGIN'] });
    expect(shown.slice(1).every(s => s.left_on === null)).toBe(true);
    await h.ok('Owner', 'PATCH', `/api/users/${id(who)}`, { active: false });
    expect(await alive(who)).toBe(401);
    expect((await get('Owner', staff.id)).still_open).toEqual([]);
    expect((await list('Owner')).some(s => s.id === staff.id)).toBe(false);
    // Switched on again elsewhere: allowed, and the mark comes back.
    await h.ok('Owner', 'PATCH', `/api/users/${id(who)}`, { active: true });
    expect((await get('Manager', staff.id)).still_open).toEqual(['LOGIN']);
    // A second time (back, left): a notice of its own; with the login already off: none.
    const returned = (await back('Manager', left.json().staff)).json();
    expect(returned.done).toEqual({ login: 'ALREADY', rider: null, waiter: null });
    const second = (await leave('Manager', returned.staff)).json();
    expect(await notices(staff.id)).toHaveLength(4);
    await h.ok('Owner', 'PATCH', `/api/users/${id(who)}`, { active: false });
    const third = (await back('Manager', second.staff)).json();
    expect(third.done.login).toBeNull();
    expect((await leave('Manager', third.staff)).json().done.login).toBe('ALREADY');
    expect(await notices(staff.id)).toHaveLength(4);
  });

  it('nobody marks himself; a Manager no Owner, but another Manager; the last Owner cannot be reached', async () => {
    const own = await add('Owner', { login_id: id('Manager') });
    expect((await leave('Manager', own)).json().error).toBe('STAFF_SELF');
    const owner = await add('Owner', { login_id: id('Owner2') });
    expect((await leave('Manager', owner)).json().error).toBe('STAFF_OWNER_RECORD');
    expect((await leave('Owner2', owner)).json().error).toBe('STAFF_SELF');
    const other = await leave('Manager2', own);
    expect(other.json()).toMatchObject({ done: { login: 'OWNER_NOTIFIED' } });
    expect((await back('Manager', other.json().staff)).json().error).toBe('STAFF_SELF');
    expect((await back('Owner', other.json().staff)).statusCode).toBe(200);
    // Two Owners mark each other at once: one of them stays (the rule counts every Owner, so the other branch's is out of the way).
    await h.admin.query('UPDATE app_user SET active = false WHERE id = $1', [id('OtherOwner')]);
    const mine = await add('Owner', { login_id: id('Owner') });
    const both = await Promise.all([leave('Owner', owner), leave('Owner2', mine)]);
    expect(both.map(r => r.statusCode).filter(code => code === 200)).toHaveLength(1);
    expect(await h.count(`SELECT count(*) AS n FROM app_user WHERE role = 'OWNER' AND active AND branch_id = 'branch-main'`)).toBe(1);
    // The leaving date of an Owner is his kind's to change too; the rest of the record is not.
    const gone = both.find(r => r.statusCode === 200)!.json().staff;
    expect(await answer('Manager2', 'PATCH', `/api/staff/${gone.id}`, { version: gone.version, left_on: yesterday })).toEqual([409, 'STAFF_OWNER_RECORD']);
    expect((await h.ok('Manager2', 'PATCH', `/api/staff/${gone.id}`, { version: gone.version, left_on: today, note: 'Ok' })).json().note).toBe('Ok');
    await h.admin.query(`UPDATE app_user SET active = true WHERE id = ANY($1)`, [[id('Owner'), id('Owner2'), id('OtherOwner')]]);
    for (const who of ['Owner', 'Owner2']) await h.login(who, h.users[who]!.username);
  });

  it('a rider with orders and money out: nothing changes and the answer names both; settled, one press switches all off (acceptance 4, 5)', async () => {
    const who = await login('Babar', 'CASHIER');
    const [r, w] = [await rider(), await waiter()];
    const staff = await add('Owner', { login_id: id(who), rider: r.id, waiter: w.id });
    await out(r.id, 2, '945');
    const [before, live] = [await audits(), (await riderRow(r.id)).live_version];
    for (const as of ['Owner', 'Manager']) {
      const refused = await leave(as, staff);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ error: 'RIDER_NOT_SETTLED', rider: { id: r.id, name: r.name }, out_orders: 2, outstanding: '2645.00', debt: '0.00' });
    }
    expect([await audits(), (await riderRow(r.id)).live_version, (await waiterRow(w.id)).active, await alive(who), (await get('Owner', staff.id)).left_on]).toEqual([before, live, true, 200, null]);
    expect(await notices(staff.id)).toEqual([]);
    expect((await get('Manager', staff.id)).rider).toMatchObject({ out_orders: 2, outstanding: '2645.00' });
    // The Riders screen still switches him off (as before); leaving does not go around the settling.
    await h.ok('Manager', 'PATCH', `/api/pos/riders/${r.id}`, { active: false });
    expect((await leave('Owner', staff)).json().error).toBe('RIDER_NOT_SETTLED');
    // Bulk deliver and bulk payment (UI Counter 6) take the ticked bills only: the other bill and the change stay on him.
    const now = (await h.ok('Cashier', 'GET', `/api/pos/riders/${r.id}/outstanding`)).json() as Json;
    for (const x of now.handovers) await h.ok('Cashier', 'POST', `/api/pos/rider-handovers/${x.id}/delivered`, {}, 200, { 'idempotency-key': key() });
    expect((await leave('Owner', staff)).json()).toMatchObject({ error: 'RIDER_NOT_SETTLED', out_orders: 2 });
    for (const [left, x] of [[1, now.handovers[0]], [0, now.handovers[1]]] as const) {
      await h.ok('Cashier', 'POST', `/api/pos/riders/${r.id}/receipts`, { handovers: [{ handover_id: x.id }], change_slip_ids: [], expected_total: '850.00' }, 201, { 'idempotency-key': key() });
      expect((await leave('Owner', staff)).json()).toMatchObject({ error: 'RIDER_NOT_SETTLED', out_orders: left, outstanding: left ? '1795.00' : '945.00' });
    }
    const paid = await settle(r.id);
    expect([paid.statusCode, paid.body.slice(0, 300)]).toEqual([201, expect.any(String)]);
    expect((await leave('Owner', staff)).json().done).toEqual({ login: 'OFF', rider: 'ALREADY', waiter: 'OFF' });
  });

  it('an unsettled rider is not unlinked or replaced either, so leaving cannot go around it; settled, he may be', async () => {
    const r = await rider();
    const staff = await add('Manager', { rider: r.id, phone: '0300-6660001' });
    const spare = await rider();
    await out(r.id, 1, '100');
    const [before, live] = [await audits(), (await riderRow(r.id)).live_version];
    for (const link of [null, spare.id, 'NEW']) {
      const refused = await h.call('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, rider: link, waiter: 'NEW' });
      expect([refused.statusCode, refused.json()]).toEqual([409, expect.objectContaining({ error: 'RIDER_NOT_SETTLED', rider: { id: r.id, name: r.name }, out_orders: 1, outstanding: '950.00' })]);
    }
    expect([await audits(), (await riderRow(r.id)).live_version, (await get('Manager', staff.id)).waiter]).toEqual([before, live, null]);
    expect((await settle(r.id)).statusCode).toBe(201);
    expect((await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, rider: spare.id })).json().rider.id).toBe(spare.id);
    expect((await riderRow(r.id)).active).toBe(true);
  });

  it('back: a record changed meanwhile is not taken back unseen', async () => {
    const staff = await add('Manager');
    const left = (await leave('Manager', staff)).json().staff;
    await h.ok('Owner', 'PATCH', `/api/staff/${staff.id}`, { version: left.version, note: 'Dobara na rakhein' });
    const stale = await back('Manager', left);
    expect([stale.statusCode, stale.json().error, stale.json().staff.note]).toEqual([409, 'STAFF_CHANGED', 'Dobara na rakhein']);
    expect((await get('Manager', staff.id)).left_on).toBe(today);
  });

  it('an open shift is told with the person, to who may see shifts; it stops nothing', async () => {
    const who = await login('Shift', 'CASHIER');
    const staff = await add('Owner', { login_id: id(who) });
    expect((await get('Manager', staff.id)).open_shift).toBe(false);
    await f.openShift(who, m.counter2, '100');
    expect((await get('Manager', staff.id)).open_shift).toBe(true);
    const blind = await login('NoShift', 'MANAGER', { overrides: [['pos.shift.manage', 'DENY']] });
    expect(await get(blind, staff.id)).not.toHaveProperty('open_shift');
    expect((await leave('Owner', staff)).statusCode).toBe(200);
  });

  it('an order put in Due is no longer with the rider; what else he has still stops him, and taking it out of Due does not give it back (UI Counter 7)', async () => {
    const r = await rider();
    const staff = await add('Manager', { rider: r.id });
    const { orders } = await out(r.id, 2, '100');
    const due = (order: string, more = '') => h.ok('Cashier', 'POST', `/api/pos/orders/${order}/due${more}`, {}, 200);
    await due(orders[0]!);
    expect((await leave('Manager', staff)).json()).toMatchObject({ error: 'RIDER_NOT_SETTLED', out_orders: 1, outstanding: '950.00' });
    await due(orders[1]!);
    expect((await h.call('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: 1, rider: null })).json()).toMatchObject({ error: 'RIDER_NOT_SETTLED', out_orders: 0, outstanding: '100.00' });
    expect((await settle(r.id)).statusCode).toBe(201);
    const left = (await leave('Manager', staff)).json();
    expect(left).toMatchObject({ done: { rider: 'OFF' }, staff: { rider: { active: false, out_orders: 0, outstanding: '0.00', debt: '0.00' } } });
    await due(orders[0]!, '/remove');
    expect(await riderRow(r.id)).toMatchObject({ active: false, out_orders: 0, outstanding: '0.00' });
    // The customer pays either of them as before.
    for (const order of orders) expect((await f.payLater('Cashier', order, f.payment('850.00', [f.cash('850.00')]))).statusCode).toBe(201);
    expect((await back('Manager', left.staff)).json().staff.still_open).toEqual([]);
  });

  it('a waiter with an open and a Due order may leave, as he may be switched off: the orders keep his name', async () => {
    const w = await waiter();
    const staff = await add('Manager', { waiter: w.id });
    const orders: string[] = [];
    for (let i = 0; i < 2; i += 1) orders.push((await f.send('Cashier', { ...f.takeaway(f.burger(), '850.00'), order_type: 'DINE_IN', waiter_id: w.id })).id as string);
    await h.ok('Cashier', 'POST', `/api/pos/orders/${orders[1]}/due`, { customer_name: 'Sara' }, 200);
    expect((await leave('Manager', staff)).json().done.waiter).toBe('OFF');
    for (const order of orders) expect(JSON.stringify((await h.ok('Manager', 'GET', `/api/pos/orders/${order}`)).json())).toContain(w.name);
  });

  it('only change out still blocks; an old written-off debt does not, and is named', async () => {
    const r = await rider();
    const staff = await add('Manager', { rider: r.id });
    const { orders, slip } = await out(r.id, 1, '200');
    const order = (await h.ok('Manager', 'GET', `/api/pos/orders/${orders[0]}`)).json() as Json;
    const cancel = await h.call('Manager', 'POST', `/api/pos/orders/${orders[0]}/cancellations`, { scope: 'ORDER', reason: 'Customer refused', expected_amount: order.subtotal ?? '850', food_came_back: true }, { 'idempotency-key': key() });
    expect([cancel.statusCode, cancel.statusCode === 201 ? '' : cancel.body]).toEqual([201, '']);
    expect((await leave('Manager', staff)).json()).toMatchObject({ error: 'RIDER_NOT_SETTLED', out_orders: 0, outstanding: '200.00' });
    const off = await h.call('Manager', 'POST', `/api/pos/riders/${r.id}/writeoffs`, { handover_ids: [], change_slip_ids: [slip.id], reason: 'Never came back', expected_total: '200', before_due_confirmed: true }, { 'idempotency-key': key() });
    expect([off.statusCode, off.statusCode === 201 ? '' : off.body]).toEqual([201, '']);
    const left = await leave('Manager', staff);
    expect(left.json()).toMatchObject({ done: { rider: 'OFF' }, staff: { rider: { active: false, outstanding: '0.00', debt: '200.00' } } });
  });

  it('a hand-over and "left" at the same moment: never an order with a rider who left', async () => {
    for (let round = 0; round < 6; round += 1) {
      const r = await rider();
      const staff = await add('Manager', { rider: r.id });
      const order = (await f.send('Cashier', f.delivery(f.burger(), '850.00'))).id as string;
      const [given, left] = await Promise.all([
        h.call('Cashier', 'POST', `/api/pos/riders/${r.id}/handovers`, { order_ids: [order], change_amount: '0', confirm_not_ready: true }, { 'idempotency-key': key() }),
        leave('Manager', staff),
      ]);
      expect([[201, 409], [409, 200]]).toContainEqual([given.statusCode, left.statusCode]);
      const now = await riderRow(r.id);
      expect(now.active).toBe(given.statusCode === 201);
      expect(now.out_orders).toBe(given.statusCode === 201 ? 1 : 0);
    }
  });

  it('two people press at once: one writes, the other hears "already"', async () => {
    const staff = await add('Manager', { waiter: (await waiter()).id });
    const both = await Promise.all([leave('Manager', staff), leave('Owner', staff)]);
    expect(both.map(r => r.statusCode)).toEqual([200, 200]);
    expect(both.map(r => r.json().done.waiter).sort()).toEqual(['ALREADY', 'OFF']);
    expect(await h.count(`SELECT count(*) AS n FROM staff_audit WHERE entity_id = $1 AND action = 'LEFT'`, [staff.id])).toBe(1);
  });

  it('switched off elsewhere while at work: the list says it, he has not left; the links of someone who left stay', async () => {
    const [r, w] = [await rider(), await waiter()];
    const staff = await add('Manager', { rider: r.id });
    await h.ok('Manager', 'PATCH', `/api/pos/riders/${r.id}`, { active: false });
    expect((await list('Manager')).find(s => s.id === staff.id)).toMatchObject({ left_on: null, rider: { active: false }, still_open: [] });
    const left = (await leave('Manager', staff)).json();
    expect(left.done.rider).toBe('ALREADY');
    for (const link of [{ rider: null }, { waiter: w.id }]) expect(await answer('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: left.staff.version, ...link })).toEqual([409, 'STAFF_LEFT_LINKS']);
    expect((await h.ok('Manager', 'PATCH', `/api/staff/${staff.id}`, { version: left.staff.version, note: 'Chabi wapas ki' })).json().note).toBe('Chabi wapas ki');
    await h.ok('Manager', 'PATCH', `/api/pos/riders/${r.id}`, { active: true });
    expect((await get('Manager', staff.id)).still_open).toEqual(['RIDER']);
  });

  it('a login turned into a department screen after linking: the link stays with its role; the Owner takes it off', async () => {
    const who = await login('Turned', 'CASHIER');
    const staff = await add('Owner', { login_id: id(who) });
    await h.ok('Owner', 'PATCH', `/api/users/${id(who)}`, { role: 'STATION', pos_department_id: m.pizzaDept });
    expect((await get('Manager', staff.id)).login).toMatchObject({ role_label: 'Department screen', active: true });
    expect((await h.ok('Owner', 'PATCH', `/api/staff/${staff.id}`, { version: 1, login_id: null })).json().login).toBeNull();
  });

  it('a rider with a planned order may leave; the plan stays for the hand-over to change', async () => {
    const r = await rider();
    const staff = await add('Manager', { rider: r.id });
    const order = (await f.send('Cashier', f.delivery(f.burger(), '850.00'))).id as string;
    const planned = await h.call('Manager', 'PUT', `/api/pos/orders/${order}/planned-rider`, { rider_id: r.id, expected_rider_id: null });
    expect([planned.statusCode, planned.statusCode === 200 ? '' : planned.body]).toEqual([200, '']);
    expect((await leave('Manager', staff)).statusCode).toBe(200);
  });
});

describe('request log', () => {
  it('a searched phone never stands in the log; the search, its refusals, every other request and each CSV do', async () => {
    const written: string[] = [];
    // Everything the app logs, read at the logger's own stream (the requests' child loggers share it).
    const log = h.app.log as unknown as Record<symbol, { write: (line: string) => unknown }>;
    const streamKey = (function find(object: object): symbol {
      return Object.getOwnPropertySymbols(object).find(symbol => symbol.description === 'pino.stream') ?? find(Object.getPrototypeOf(object));
    })(log);
    const write = vi.spyOn(log[streamKey]!, 'write').mockImplementation(line => { written.push(line); return true; });
    const staff = await add('Manager');
    for (const [who, url] of [['Manager', '/api/staff?search=0300-9191919'], ['Cashier', '/api/staff?search=0300-9191919'], ['Manager', '/api/staff.csv?search=0300-9191919&state=all'],
      ['Manager', `/api/staff/${staff.id}`], ['Manager', `/api/staff/${randomUUID()}`]] as const) await h.call(who, 'GET', url);
    await leave('Cashier', staff);
    await new Promise(resolve => setTimeout(resolve, 100));
    write.mockRestore();
    const lines = written.join('').split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Json);
    expect(written.join('')).not.toMatch(/9191919/);
    expect(lines.filter(l => l.statusCode).map(l => [l.method, l.url, l.statusCode])).toEqual([['GET', '/api/staff', 200], ['GET', '/api/staff', 403], ['GET', '/api/staff.csv', 200]]);
    expect(lines.filter(l => l.msg === 'STAFF_EXPORTED')).toMatchObject([{ userId: id('Manager'), rows: 0, filters: { state: 'all', searched: true } }]);
    expect(lines.filter(l => l.msg === 'request completed' && l.res).map(l => l.res.statusCode)).toEqual([201, 200, 404, 403]);
  });
});

describe('list, CSV, activity', () => {
  let who: Json;
  beforeEach(async () => { who ??= await add('Manager', { name: `=${uniq('Formula')}`, phone: '+92 300 9990001', department: 'Parking', position_id: position.Guard }); });

  it('filters and the CSV with the same rows', async () => {
    expect((await list('Manager', `?position_id=${position.Guard}&department=parking`)).map(s => s.id)).toEqual([who.id]);
    expect((await list('Manager', '?search=03009990')).map(s => s.id)).toEqual([who.id]);
    expect(await answer('Manager', 'GET', '/api/staff?branch=x')).toEqual([400, 'VALIDATION_ERROR']);
    const all = await list('Manager', '?state=all');
    expect(all.map(s => s.name.toLowerCase())).toEqual([...all.map(s => s.name.toLowerCase())].sort());
    const csv = await h.ok('Manager', 'GET', '/api/staff.csv?department=Parking');
    expect(csv.headers['content-disposition']).toBe(`attachment; filename="staff-${today}.csv"`);
    expect(csv.body.split('\r\n')[1]).toMatch(/^'=Formula [^,]+,'\+92 300 9990001,Guard,Parking,,,,,,,$/);
  });

  it('the activity names what was done and that a phone changed, never the number; only for who may see the section', async () => {
    await h.ok('Manager', 'PATCH', `/api/staff/${who.id}`, { version: 1, phone: '0300-9990002', department: 'Counter' });
    await h.ok('Manager', 'PATCH', `/api/staff/${who.id}`, { version: 2, note: 'Raat' });
    const left = (await leave('Manager', { ...who, version: 3 })).json().staff;
    await back('Manager', left);
    const page = (await h.ok('Owner', 'GET', '/api/activity?section=USERS&limit=100')).json() as Json[];
    const mine = page.filter(a => String(a.text).includes(who.name));
    expect(mine.map(a => a.text)).toEqual([`ne ${who.name} ko wapas kaam par liya`, `ne likha ke ${who.name} ne kaam chhor diya`, `ne ${who.name} ka staff record badla`, `ne ${who.name} ka staff record badla`,
      `ne ${who.name} ko staff mein daala`]);
    expect(mine[3]!.changes).toEqual([{ label: 'Phone', kind: 'hidden', before: null, after: 'Badla gaya' }, { label: 'Department', kind: 'text', before: 'Parking', after: 'Counter' }]);
    expect(mine[2]!.changes.map((c: Json) => c.label)).toEqual(['Note']);
    expect(mine[0]!.changes).toEqual([expect.objectContaining({ label: 'Kaam chhora', after: 'Khali' })]);
    expect(JSON.stringify(mine)).not.toMatch(/999000/);
    expect((await h.call('Manager', 'GET', '/api/activity?section=USERS')).statusCode).toBe(403);
  });
});
