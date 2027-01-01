import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dateText } from '../../src/activity/domain/row-view.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3 } from './helpers/pos3-fixtures.js';

/**
 * Mahir 11.1, the follow-up calls of CRM-3 in the Activity (PKQ-390, docs/engineering/mahir-11.1-activity-contract.md 3, 6),
 * on real PostgreSQL, every step through the API: what each step says, what never leaves (answer, note, reason, subject,
 * phone), who sees it, and migration 202612310930 with these rows: Down, Up, a second run, a backup restored.
 */
const h = createHarness('mahir111calls');
const f = pos3(h);
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const URL_DB = process.env.TEST_DATABASE_URL!;
const CALLS = '/api/pos/follow-up-calls';
/** The Karachi day `n` days from now, and as the log writes it. */
const day = (n: number) => new Date(Date.now() + 5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const shown = (n: number) => dateText(day(n));
const post = async (who: string, url: string, body: unknown, status = 201): Promise<Json> => (await h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() })).json();
const log = async (query = 'section=all', who = 'Owner'): Promise<Json[]> => (await h.ok(who, 'GET', `/api/activity?${query}&limit=100`)).json();
const csv = async (who = 'Owner') => (await h.ok(who, 'GET', '/api/activity/export.csv?section=all')).body;
const isCall = (row: Json) => /follow-up call/.test(row.text);
const callRows = async (query?: string, who?: string) => (await log(query, who)).filter(isCall);
const changes = (row: Json | undefined) => row?.changes.map((c: Json) => [c.label, c.before, c.after]);
/** The call rows a piece of work adds, newest first, and how many rows it adds in all. */
async function added(work: () => Promise<unknown>): Promise<{ calls: Json[]; all: number }> {
  const known = new Set((await log()).map(row => row.id));
  await work();
  const rows = (await log()).filter(row => !known.has(row.id));
  return { calls: rows.filter(isCall), all: rows.length };
}
const PAGE = (schema: string) => `SELECT * FROM ${schema}.activity_log_page('branch-main', now() - interval '1 day', now() + interval '1 minute', ARRAY['CUSTOMERS'], NULL, NULL, false, NULL, NULL, NULL, NULL, 501)`;
const page = async () => (await h.admin.query(PAGE(h.schema))).rows as Json[];

/** What must be found in no answer: all of it is in the calls or in the customer. */
const SECRET = ['03214440077', 'Raaz baat', 'Raaz note', 'Raaz wajah', 'WILL_ORDER', 'NOT_NOW', 'NO_ANSWER', 'WRONG_NUMBER', 'COMPLAINED', 'NO_CONTACT', 'WIN_BACK', 'SPECIAL_DAY', 'Shaadi Raaz'];
const leaked = (text: string) => SECRET.filter(value => text.includes(value));

const customer = async (name: string, extra: Json = {}) => (await f.customer({ name, credit_allowed: false, credit_limit: '0', ...extra }) as Json).id as string;
const make = async (customer_id: string, extra: Json = {}) => (await post('Manager', CALLS, {
  customer_ids: [customer_id], kind: 'WIN_BACK', subject: 'Raaz baat', assigned_to: h.users.Cashier!.id, due_date: day(1), ...extra })).calls[0].id as string;
const change = (id: string, expected_version: number, body: Json) => h.ok('Manager', 'POST', `${CALLS}/${id}/change`, { expected_version, ...body }, 200);
const answer = (who: string, id: string, expected_version: number, body: Json) => h.ok(who, 'POST', `${CALLS}/${id}/answer`, { expected_version, note: 'Raaz note', ...body }, 200);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('the steps of a call', () => {
  it('made, given to another, another day, both, answered without an answer, cancelled: one row each, what was done and by whom', async () => {
    let id = '';
    const nasreen = await customer('Nasreen', { phone: '03214440077' });
    const { calls, all } = await added(async () => {
      id = await make(nasreen);
      await change(id, 1, { assigned_to: h.users.Cashier2!.id });
      await change(id, 2, { due_date: day(3) });
      await change(id, 3, { assigned_to: h.users.Cashier!.id, due_date: day(5) });
      await answer('Cashier', id, 4, { answer: 'NO_ANSWER', next_date: day(7) });
      await change(id, 5, { due_date: day(8) });
      await h.ok('Manager', 'POST', `${CALLS}/${id}/cancel`, { expected_version: 6, reason: 'Raaz wajah' }, 200);
    });
    expect(all).toBe(7);
    expect(calls.reverse().map(row => [row.who.name, row.kind, row.text])).toEqual([
      ['Manager Person', 'CREATE', 'ne follow-up call banayi aur Cashier Person ko di'],
      ['Manager Person', 'CHANGE', 'ne follow-up call Cashier2 Person ko di'],
      ['Manager Person', 'CHANGE', 'ne follow-up call ki tareekh badli'],
      ['Manager Person', 'CHANGE', 'ne follow-up call Cashier Person ko di aur tareekh badli'],
      ['Cashier Person', 'CHANGE', 'ne follow-up call ka jawab likha'],
      ['Manager Person', 'CHANGE', 'ne follow-up call ki tareekh badli'],
      ['Manager Person', 'CANCEL', 'ne follow-up call cancel ki'],
    ]);
    expect(calls.map(changes)).toEqual([
      [['Kis ko di', null, 'Cashier Person'], ['Kab tak', null, shown(1)]],
      [['Kis ko di', 'Cashier Person', 'Cashier2 Person']],
      [['Kab tak', shown(1), shown(3)]],
      [['Kis ko di', 'Cashier2 Person', 'Cashier Person'], ['Kab tak', shown(3), shown(5)]],
      // The new day comes only with "no answer": it would say which answer it was.
      [],
      [['Kab tak', shown(7), shown(8)]],
      [],
    ]);
    expect(calls.every(row => row.where === 'Nasreen' && row.section === 'CUSTOMERS' && !row.important)).toBe(true);
  });

  it('every answer gives the same row, and the function gives the answer no field at all', async () => {
    for (const given of ['WILL_ORDER', 'NOT_NOW', 'WRONG_NUMBER', 'COMPLAINED', 'NO_CONTACT']) {
      const id = await make(await customer(uniq('Customer')));
      const { calls } = await added(() => answer('Cashier', id, 1, { answer: given }));
      expect([given, calls.map(row => [row.text, row.kind, row.changes, row.more_changes])]).toEqual([given, [['ne follow-up call ka jawab likha', 'CHANGE', [], 0]]]);
    }
    const answered = (await page()).filter(row => row.action === 'ANSWERED');
    expect(answered).toHaveLength(6);
    expect(answered.every(row => JSON.stringify([row.before_data, row.after_data]) === '[null,{}]')).toBe(true);
  });

  it('closed from the page of the customer ("Rabta na karein"), and a call for a special day', async () => {
    const id = await customer('Bilal', { special_days: [{ name: 'Shaadi Raaz', day: day(4).slice(5) }] });
    const { calls } = await added(async () => {
      await make(id, { kind: 'SPECIAL_DAY', special_date: day(4) });
      await h.ok('Manager', 'PUT', `/api/pos/customers/${id}/no-contact`, { no_contact: true }, 200);
    });
    expect(calls.map(row => [row.kind, row.text, row.where])).toEqual([
      ['CANCEL', 'ne follow-up call band ki, customer se rabta na karein', 'Bilal'], ['CREATE', 'ne follow-up call banayi aur Cashier Person ko di', 'Bilal']]);
    expect(changes(calls[1])).toEqual([['Kis ko di', null, 'Cashier Person'], ['Kab tak', null, shown(1)]]);
  });
});

describe('what never leaves, and who sees the rest', () => {
  it('answer, note, reason, subject, kind and phone: not from the function, the JSON, the CSV or a search', async () => {
    const stored = JSON.stringify((await h.admin.query('SELECT k.kind, k.subject, e.answer, e.note, c.phone, c.special_day_1_name FROM pos_follow_up_event e JOIN pos_follow_up_call k ON k.id = e.call_id JOIN pos_customer c ON c.id = k.customer_id')).rows);
    expect(leaked(stored)).toEqual(SECRET);
    expect(leaked(JSON.stringify((await page()).filter(row => row.source === 'pos_follow_up_event')))).toEqual([]);
    expect(leaked(JSON.stringify(await log()))).toEqual([]);
    expect(leaked(await csv())).toEqual([]);
    expect((await csv()).split('ne follow-up call').length - 1).toBe((await callRows()).length);
    for (const value of SECRET) expect([value, await log(`section=all&search=${encodeURIComponent(value)}`)]).toEqual([value, []]);
  });

  it('found by the name of the customer; section, kind, person, dates and counts as every other row', async () => {
    const all = await callRows();
    expect((await callRows('section=all&search=nasree')).map(row => row.id)).toEqual(all.filter(row => row.where === 'Nasreen').map(row => row.id));
    expect(await callRows('section=CUSTOMERS')).toHaveLength(all.length);
    expect(await callRows('section=ORDERS')).toEqual([]);
    expect(await callRows('section=important')).toEqual([]);
    expect((await callRows('section=all&kind=CANCEL')).map(row => row.where)).toEqual(['Bilal', 'Nasreen']);
    const own = await callRows(`section=all&person=${h.users.Cashier!.id}`);
    expect([own.length, new Set(own.map(row => row.text))]).toEqual([6, new Set(['ne follow-up call ka jawab likha'])]);
    const at = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    expect(await callRows(`section=all&from=${at(-3)}&to=${at(-2)}`)).toEqual([]);
    const customers = (await h.ok('Owner', 'GET', '/api/activity/counts')).json().sections.find((s: Json) => s.section === 'CUSTOMERS').count;
    expect(customers).toBe((await log('section=CUSTOMERS')).length);
  });

  it('only who may open every call: a Manager; not when a code is blocked, not a Cashier, who opens only his own; never another branch', async () => {
    const view: [string, 'GRANT' | 'DENY'] = ['activity.view', 'GRANT'];
    await h.addUser('Sees', 'MANAGER', { overrides: [view] });
    await h.addUser('NoView', 'MANAGER', { overrides: [view, ['crm.followup.view', 'DENY']] });
    await h.addUser('NoManage', 'MANAGER', { overrides: [view, ['crm.followup.manage', 'DENY']] });
    await h.addUser('Teller', 'CASHIER', { overrides: [view] });
    const all = await callRows();
    expect((await callRows('section=all', 'Sees')).map(row => row.id)).toEqual(all.map(row => row.id));
    // A call given to him and answered by him: still not in the log, which cannot tell his calls from the others.
    await answer('Teller', await make(await customer('Teller ka customer'), { assigned_to: h.users.Teller!.id }), 1, { answer: 'NOT_NOW' });
    for (const who of ['NoView', 'NoManage', 'Teller']) {
      expect([who, await callRows('section=all', who), await callRows('section=all&search=nasreen', who), /follow-up call/.test(await csv(who))]).toEqual([who, [], [], false]);
      const rows = await log('section=CUSTOMERS', who);
      expect([who, rows.length > 0]).toEqual([who, true]);
      expect((await h.ok(who, 'GET', '/api/activity/counts')).json().sections.find((s: Json) => s.section === 'CUSTOMERS').count).toBe(rows.length);
    }
    await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
    expect(await callRows('section=all', 'Other')).toEqual([]);
    const theirs = (await h.ok('Other', 'POST', '/api/pos/customers', { name: 'Doosri Branch', phone: '0333 5556667', credit_allowed: false, credit_limit: '0' }, 201)).json().id;
    await post('Other', CALLS, { customer_ids: [theirs], kind: 'OTHER', assigned_to: h.users.Other!.id, due_date: day(0) });
    expect((await callRows('section=all', 'Other')).map(row => row.where)).toEqual(['Doosri Branch']);
    expect((await callRows()).some(row => row.where === 'Doosri Branch')).toBe(false);
  });
});

describe('the migration 202612310930', () => {
  const MIGRATION = '202612310930_activity_follow_up_calls';
  const view = async () => (await h.admin.query(`SELECT pg_get_viewdef('activity_log'::regclass) AS sql, c.relacl::text AS acl, c.relowner::text AS owner FROM pg_class c WHERE c.oid = 'activity_log'::regclass`)).rows[0] as Json;
  const index = () => h.count(`SELECT count(*) AS n FROM pg_indexes WHERE schemaname = $1 AND indexname = 'pos_follow_up_event_activity_idx'`, [h.schema]);

  it('with these rows: Down leaves the view as it was before, Up brings the same rows back; a second run is a no-op; rights stay', async () => {
    const [rows, now] = [await log(), await view()];
    await runAuthoritativeMigrateDownTo(URL_DB, h.schema, MIGRATION);
    await runAuthoritativeMigrateDown(URL_DB, h.schema);
    const before = await view();
    expect(before.sql).not.toContain('pos_follow_up_event');
    expect(now.sql.startsWith(before.sql.replace(/;\s*$/, ''))).toBe(true);
    expect([before.acl, before.owner, await index()]).toEqual([now.acl, now.owner, 0]);
    // The log without the calls works, with everything else.
    expect(await log()).toEqual(rows.filter(row => !isCall(row)));
    // Exactly the text that a database has which never had this migration.
    const fresh = `${h.schema}_f`;
    await h.admin.query(`CREATE SCHEMA ${fresh}`);
    try {
      await runAuthoritativeMigrate(URL_DB, fresh, String(await h.count('SELECT count(*) AS n FROM pgmigrations')));
      const db = new Client({ connectionString: URL_DB, options: `-c search_path=${fresh}` });
      await db.connect();
      try { expect(before.sql).toBe((await db.query(`SELECT pg_get_viewdef('activity_log'::regclass) AS sql`)).rows[0].sql); } finally { await db.end(); }
    } finally { await h.admin.query(`DROP SCHEMA ${fresh} CASCADE`); }

    await runAuthoritativeMigrate(URL_DB, h.schema);
    const n = await h.count('SELECT count(*) AS n FROM pgmigrations');
    await runAuthoritativeMigrate(URL_DB, h.schema);
    expect(await h.count('SELECT count(*) AS n FROM pgmigrations')).toBe(n);
    expect([await view(), await index()]).toEqual([now, 1]);
    expect(await log()).toEqual(rows);
    const denied = (sql: string) => h.runtime.query(sql).then(() => 'ok', (error: { code: string }) => error.code);
    expect(await denied('SELECT 1 FROM activity_log LIMIT 1')).toBe('42501');
  });

  it('the Down refuses, and changes nothing, when the view does not end with this part', async () => {
    await runAuthoritativeMigrateDownTo(URL_DB, h.schema, MIGRATION);
    const now = await view();
    await h.admin.query(`DO $$ BEGIN EXECUTE 'CREATE OR REPLACE VIEW activity_log AS ' || rtrim(pg_get_viewdef('activity_log'::regclass), E'; \\n')
      || ' UNION ALL SELECT ''later'', id, branch_id, created_at, ''CUSTOMERS'', ''CHANGE'', false, NULL, NULL, ''X'', ''X'', id, NULL, NULL, NULL FROM pos_customer WHERE false'; END $$`);
    const later = await view();
    await expect(runAuthoritativeMigrateDown(URL_DB, h.schema)).rejects.toThrow(/Rollback of 202612310930 refused/);
    expect([await view(), await index()]).toEqual([later, 1]);
    await h.admin.query(`CREATE OR REPLACE VIEW activity_log AS ${now.sql}`);
    await runAuthoritativeMigrate(URL_DB, h.schema);
  });

  it('a backup restores, and the function answers the same there', async () => {
    const name = `itp_restore_${uniq('x').replace(/[^a-z0-9]/gi, '').toLowerCase()}`;
    const folder = await mkdtemp(join(tmpdir(), 'itp-restore-'));
    const target = new URL(URL_DB);
    target.pathname = `/${name}`;
    await h.admin.query(`CREATE DATABASE ${name}`);
    try {
      const run = promisify(execFile);
      await run('pg_dump', ['-Fc', '-n', h.schema, '-d', URL_DB, '-f', join(folder, 'b.dump')]);
      await run('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '-d', target.toString(), join(folder, 'b.dump')], { maxBuffer: 16 * 1024 * 1024 });
      const copy = new Client({ connectionString: target.toString() });
      await copy.connect();
      try {
        const there = (await copy.query(PAGE(h.schema))).rows;
        expect(there.filter((row: Json) => row.source === 'pos_follow_up_event').length).toBeGreaterThan(15);
        expect(there).toEqual(await page());
      } finally { await copy.end(); }
    } finally {
      await h.admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await rm(folder, { recursive: true, force: true });
    }
  }, 60_000);
});
