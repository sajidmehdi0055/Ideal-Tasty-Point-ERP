import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 1.5 on real PostgreSQL (docs/engineering/mahir-1.5-remarks-contract.md 4, 5, 9): the ready-note
 * list (generic setup routes, setup audit, start list), the order's kitchen and bill remarks on Send and Pay & Send and
 * every read shape (detail, KDS card and live row, receipt and unpaid bill; never on the board row), "Add items" (keeps
 * them, refuses the keys), the database checks, guard and grants, and the Down. Real login, the shipped
 * runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir15');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const LAST_15 = '202612260010_pos_remarks';
const OTHER_BRANCH = 'branch-other';
const mango = (instruction?: string) => [{ ...ITEM(m.mango.size, 1, '300.00'), ...(instruction ? { instruction } : {}) }];
const takeaway = (extra: Json = {}) => f.takeaway(mango(), '300.00', m.counter, extra);
const createOrder = (body: Json) => h.call('Cashier', 'POST', '/api/pos/orders', body, { 'idempotency-key': key() });
const addItems = (orderId: string, extra: Json = {}) => h.call('Cashier', 'POST', `/api/pos/orders/${orderId}/lines`,
  { menu_version: '1', expected_batch_total: '300.00', lines: mango(), ...extra }, { 'idempotency-key': key() });
const getOrder = async (id: string) => (await h.ok('Cashier', 'GET', `/api/pos/orders/${id}`)).json();
const live = async (type: 'POS_ORDER' | 'KDS_TICKET', id: string) =>
  (await h.admin.query(`SELECT fields, live_version::text AS v FROM data_change WHERE entity_type = $1 AND entity_key = $2 ORDER BY live_version DESC LIMIT 1`,
    [type, id])).rows[0];
const addNote = async (name = uniq('Kam mirch'), extra: Json = {}) => (await h.ok('Manager', 'POST', '/api/pos/ready-notes', { name, ...extra })).json();
const noteAudits = async (id: string) => (await h.admin.query(`SELECT action, menu_version, before_data, after_data FROM menu_audit
  WHERE entity_type = 'READY_NOTE' AND entity_id = $1 ORDER BY occurred_at, id`, [id])).rows;
const orderAudit = async (id: string, action: string) => (await h.admin.query(`SELECT before_data, after_data FROM pos_order_audit
  WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = $2 ORDER BY occurred_at DESC LIMIT 1`, [id, action])).rows[0];

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('ready-note list (5.1, D-2, D-3): generic setup routes, pos.setup, setup audit', () => {
  it('Manager adds with Urdu text (201, audit CREATE without menu version), edits, clears the Urdu text; same values write nothing; Cashier 403', async () => {
    const name = uniq('Kam mirch');
    const created = await h.call('Manager', 'POST', '/api/pos/ready-notes', { name: ` ${name} `, name_ur: ' کم مرچ ', sort_order: 3 });
    expect(created.statusCode).toBe(201);
    const note = created.json();
    expect(note).toMatchObject({ name, name_ur: 'کم مرچ', sort_order: 3, active: true });
    expect(Object.keys(note)).toEqual(['id', 'name', 'name_ur', 'sort_order', 'active', 'created_at', 'updated_at']);
    expect(created.headers['x-menu-version']).toBeUndefined();
    expect(await noteAudits(note.id)).toEqual([{ action: 'CREATE', menu_version: null, before_data: null, after_data: note }]);
    const edited = (await h.ok('Manager', 'PATCH', `/api/pos/ready-notes/${note.id}`, { sort_order: 1 })).json();
    expect(edited).toMatchObject({ sort_order: 1, name_ur: 'کم مرچ' });
    expect((await h.ok('Manager', 'PATCH', `/api/pos/ready-notes/${note.id}`, { sort_order: 1, name_ur: 'کم مرچ', active: true })).json()).toEqual(edited);
    expect((await noteAudits(note.id)).map(a => a.action)).toEqual(['CREATE', 'UPDATE']);
    const cleared = (await h.ok('Manager', 'PATCH', `/api/pos/ready-notes/${note.id}`, { name_ur: '' })).json();
    expect(cleared.name_ur).toBeNull();
    const audits = await noteAudits(note.id);
    expect(audits.map(a => a.action)).toEqual(['CREATE', 'UPDATE', 'UPDATE']);
    expect(audits[2]).toMatchObject({ before_data: { name_ur: 'کم مرچ' }, after_data: { name_ur: null }, menu_version: null });
    const off = (await h.ok('Manager', 'PATCH', `/api/pos/ready-notes/${note.id}`, { active: false })).json();
    expect(off.active).toBe(false);
    for (const [method, url, body] of [['GET', '/api/pos/ready-notes', undefined], ['POST', '/api/pos/ready-notes', { name: uniq('X') }],
      ['PATCH', `/api/pos/ready-notes/${note.id}`, { active: true }]] as const) {
      const response = await h.call('Cashier', method, url, body);
      expect([method, response.statusCode, response.json().error]).toEqual([method, 403, 'FORBIDDEN']);
    }
    expect((await h.call('Manager', 'DELETE', `/api/pos/ready-notes/${note.id}`)).statusCode).toBe(404);
  });

  it('look-alike note text is 409 DUPLICATE_READY_NOTE_NAME with existing_id (create and rename); unknown / other branch 404', async () => {
    const name = uniq('No onion');
    const first = await addNote(name);
    for (const clash of [name.toUpperCase(), name.replace('N', 'N\u200c')]) {
      const response = await h.call('Manager', 'POST', '/api/pos/ready-notes', { name: clash });
      expect([response.statusCode, response.json().error, response.json().existing_id]).toEqual([409, 'DUPLICATE_READY_NOTE_NAME', first.id]);
    }
    const second = await addNote();
    const rename = await h.call('Manager', 'PATCH', `/api/pos/ready-notes/${second.id}`, { name: name.toLowerCase() });
    expect([rename.statusCode, rename.json().error, rename.json().existing_id]).toEqual([409, 'DUPLICATE_READY_NOTE_NAME', first.id]);
    const other = randomUUID();
    await h.admin.query('INSERT INTO pos_ready_note (id, branch_id, name) VALUES ($1, $2, $3)', [other, OTHER_BRANCH, name]);
    for (const id of [randomUUID(), other]) {
      const response = await h.call('Manager', 'PATCH', `/api/pos/ready-notes/${id}`, { active: false });
      expect([response.statusCode, response.json().error]).toEqual([404, 'POS_READY_NOTE_NOT_FOUND']);
    }
  });

  it('search by note text or Urdu text; GET /api/pos/start lists the active notes only, in sort order, with id, name and name_ur', async () => {
    const urdu = await addNote(uniq('Without onion'), { name_ur: 'بغیر پیاز', sort_order: 9000 });
    const found = (await h.ok('Manager', 'GET', `/api/pos/ready-notes?search=${encodeURIComponent('پیاز')}`)).json() as Json[];
    expect(found.map(n => n.id)).toEqual([urdu.id]);
    const off = await addNote(uniq('Off note'), { sort_order: 0 });
    await h.ok('Manager', 'PATCH', `/api/pos/ready-notes/${off.id}`, { active: false });
    const start = (await h.ok('Cashier', 'GET', '/api/pos/start')).json();
    const all = (await h.ok('Manager', 'GET', '/api/pos/ready-notes?active=true&limit=200')).json() as Json[];
    expect(start.ready_notes).toEqual(all.map(n => ({ id: n.id, name: n.name, name_ur: n.name_ur })));
    expect(start.ready_notes.map((n: Json) => n.id)).not.toContain(off.id);
    expect(start.ready_notes.at(-1)).toEqual({ id: urdu.id, name: urdu.name, name_ur: 'بغیر پیاز' });
  });
});

describe('order remarks (5.2, 5.3, D-6 – D-8)', () => {
  const kitchen = 'Kam mirch, Jaldi';
  const bill = 'Office party';

  it('Send with both: create answer, detail, KDS card / ticket / live row (kitchen only), unpaid bill (bill only), audit; board row neither', async () => {
    const response = await createOrder(takeaway({ kitchen_remark: ` ${kitchen} `, bill_remark: bill, customer_name: 'Imran Ali' }));
    expect(response.statusCode).toBe(201);
    const order = response.json();
    expect(order).toMatchObject({ kitchen_remark: kitchen, bill_remark: bill });
    const detail = await getOrder(order.id);
    expect(detail).toMatchObject({ kitchen_remark: kitchen, bill_remark: bill });
    // The answer built from the save equals the read API on the two fields.
    expect([order.kitchen_remark, order.bill_remark]).toEqual([detail.kitchen_remark, detail.bill_remark]);
    const card = (await h.ok('Owner', 'GET', '/api/kds/board')).json().open.find((c: Json) => c.order_id === order.id);
    expect(card.kitchen_remark).toBe(kitchen);
    expect(card).not.toHaveProperty('bill_remark');
    expect((await h.ok('Owner', 'GET', `/api/kds/tickets/${card.id}`)).json()).toMatchObject({ kitchen_remark: kitchen });
    const liveCard = (await live('KDS_TICKET', card.id)).fields;
    expect(liveCard.kitchen_remark).toBe(kitchen);
    // Mahir 2.1 (PKQ-107): the customer name and the order taker's name on the card, the ticket and the live row; never the phone.
    const names = { customer_name: detail.customer_name, taken_by_name: detail.taken_by_name };
    expect(names.customer_name).toBe('Imran Ali');
    expect(names.taken_by_name).toEqual(expect.any(String));
    expect(card).toMatchObject(names);
    expect((await h.ok('Owner', 'GET', `/api/kds/tickets/${card.id}`)).json()).toMatchObject(names);
    expect(liveCard).toMatchObject(names);
    expect(card).not.toHaveProperty('customer_phone');
    expect(liveCard).not.toHaveProperty('bill_remark');
    const receipt = (await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json().receipt;
    expect(receipt).toMatchObject({ kind: 'UNPAID_BILL', bill_remark: bill });
    expect(receipt).not.toHaveProperty('kitchen_remark');
    const board = (await h.ok('Cashier', 'GET', '/api/pos/orders?state=IN_KITCHEN&limit=200')).json() as Json[];
    const row = board.find(o => o.id === order.id);
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty('kitchen_remark');
    expect(row).not.toHaveProperty('bill_remark');
    const liveRow = (await live('POS_ORDER', order.id)).fields;
    expect(liveRow).not.toHaveProperty('kitchen_remark');
    expect(liveRow).not.toHaveProperty('bill_remark');
    expect((await orderAudit(order.id, 'CREATE')).after_data).toMatchObject({ kitchen_remark: kitchen, bill_remark: bill });
  });

  it('Pay & Send (dine-in) with both: paid; the receipt and its reprint carry the bill remark, the cards the kitchen remark', async () => {
    const paid = await f.paid('Cashier', { ...f.dineIn(mango(), '300.00'), kitchen_remark: kitchen, bill_remark: bill },
      f.payment('300.00', [f.cash('300.00')]));
    expect(paid.order).toMatchObject({ payment_state: 'PAID', kitchen_remark: kitchen, bill_remark: bill });
    expect(paid.receipt).toMatchObject({ kind: 'RECEIPT', bill_remark: bill });
    expect(paid.receipt).not.toHaveProperty('kitchen_remark');
    expect((await h.ok('Cashier', 'GET', `/api/pos/bills/${paid.bill.id}`)).json().receipt).toMatchObject({ bill_remark: bill });
    expect((await live('KDS_TICKET', paid.order.tickets[0].id)).fields).toMatchObject({ kitchen_remark: kitchen });
  });

  it('blank -> null (not in the audit); 141 characters or a new line -> 400 on its path, nothing written', async () => {
    const order = (await createOrder(takeaway({ kitchen_remark: '   ', bill_remark: null }))).json();
    expect(order).toMatchObject({ kitchen_remark: null, bill_remark: null });
    expect((await live('KDS_TICKET', order.tickets[0].id)).fields.kitchen_remark).toBeNull();
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json().receipt.bill_remark).toBeNull();
    const audit = (await orderAudit(order.id, 'CREATE')).after_data;
    expect(audit).not.toHaveProperty('kitchen_remark');
    expect(audit).not.toHaveProperty('bill_remark');
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    for (const [field, value] of [['kitchen_remark', 'x'.repeat(141)], ['bill_remark', 'x'.repeat(141)], ['kitchen_remark', 'a\nb']] as const) {
      const response = await createOrder(takeaway({ [field]: value }));
      expect([response.statusCode, response.json().error]).toEqual([400, 'VALIDATION_ERROR']);
      expect(JSON.stringify(response.json())).toContain(field);
    }
    const max = await createOrder(takeaway({ bill_remark: 'x'.repeat(140) }));
    expect(max.json().bill_remark).toHaveLength(140);
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders + 1);
  });

  it('"Add items": a remark key is 400; the order keeps its remarks and the new batch\'s tickets show the kitchen remark', async () => {
    const order = (await createOrder(takeaway({ kitchen_remark: kitchen, bill_remark: bill }))).json();
    for (const extra of [{ kitchen_remark: 'Changed' }, { bill_remark: null }]) {
      const response = await addItems(order.id, extra);
      expect([response.statusCode, response.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    }
    const added = await addItems(order.id);
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ kitchen_remark: kitchen, bill_remark: bill, last_batch_no: 2 });
    const second = (added.json().tickets as Json[]).find(t => t.batch_no === 2)!;
    expect((await live('KDS_TICKET', second.id)).fields).toMatchObject({ kitchen_remark: kitchen, batch_no: 2 });
  });

  it('a line instruction with a ready-note text reaches the KDS card as before', async () => {
    const note = await addNote(uniq('Extra spicy'));
    const order = (await createOrder({ ...f.takeaway(mango(note.name), '300.00') })).json();
    const card = (await live('KDS_TICKET', order.tickets[0].id)).fields;
    expect(card.lines[0].instruction).toBe(note.name);
    expect(card.kitchen_remark).toBeNull();
  });

  it('an order with remarks still gets a live-version bump (Ready), is paid later and Done', async () => {
    const order = (await createOrder(takeaway({ kitchen_remark: kitchen, bill_remark: bill }))).json();
    const before = BigInt((await live('POS_ORDER', order.id)).v);
    for (const ticket of order.tickets) await h.ok('Owner', 'POST', `/api/kds/tickets/${ticket.id}/ready`, {}, 200);
    expect(BigInt((await live('POS_ORDER', order.id)).v)).toBeGreaterThan(before);
    const paid = await f.payLater('Cashier', order.id, f.payment('300.00', [f.cash('300.00')]));
    expect(paid.statusCode).toBe(201);
    expect(paid.json().receipt).toMatchObject({ bill_remark: bill });
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    expect(await getOrder(order.id)).toMatchObject({ kitchen_status: 'DONE', payment_state: 'PAID', kitchen_remark: kitchen, bill_remark: bill });
  });
});

describe('database checks, guard and grants (contract 4)', () => {
  let tokenSeq = 90_000;
  const day = async () => (await h.admin.query(`SELECT id FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN'`, [BRANCH])).rows[0].id as string;
  /** One transaction as the schema owner, always rolled back; the error text (constraint name first) or null. */
  async function attempt(work: (client: PoolClient) => Promise<unknown>): Promise<string | null> {
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await work(client);
      return null;
    } catch (error) {
      const e = error as { constraint?: string; message: string };
      return `${e.constraint ?? ''} ${e.message}`;
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
  const insert = (fields: Json) => attempt(async client => {
    tokenSeq += 1;
    const row: Json = {
      id: randomUUID(), branch_id: BRANCH, order_number: 9_000_000 + tokenSeq, business_day_id: await day(), token_no: tokenSeq, order_type: 'TAKEAWAY',
      pos_counter_id: m.counter, taken_by: h.users.Owner!.id, items_total: '0', ...fields,
    };
    const columns = Object.keys(row);
    await client.query(`INSERT INTO pos_order (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, columns.map(c => row[c]));
  });
  let note: Json;
  beforeAll(async () => { note = await addNote(); });

  it('pos_ready_note: text and Urdu length / spaces, look-alike texts per branch, no delete / truncate, id and branch fixed', async () => {
    const add = (name: string, nameUr: string | null = null, branch = BRANCH) => attempt(c => c.query(
      'INSERT INTO pos_ready_note (id, branch_id, name, name_ur) VALUES ($1, $2, $3, $4)', [randomUUID(), branch, name, nameUr]));
    expect(await add('x'.repeat(41))).toMatch(/pos_ready_note_name_check/);
    expect(await add(' Kam mirch')).toMatch(/pos_ready_note_name_check/);
    expect(await add('x'.repeat(40), 'ک'.repeat(40))).toBeNull();
    expect(await add(uniq('Y'), 'ک'.repeat(41))).toMatch(/pos_ready_note_name_ur_check/);
    expect(await add(uniq('Y'), ' کم')).toMatch(/pos_ready_note_name_ur_check/);
    expect(await add(note.name.toUpperCase())).toMatch(/^pos_ready_note_branch_name_key_unique/);
    expect(await add(`${note.name}\u200d`)).toMatch(/^pos_ready_note_branch_name_key_unique/);
    expect(await add(note.name, null, 'branch-third')).toBeNull();
    expect(await attempt(c => c.query('DELETE FROM pos_ready_note WHERE id = $1', [note.id]))).not.toBeNull();
    expect(await attempt(c => c.query('TRUNCATE pos_ready_note CASCADE'))).not.toBeNull();
    expect(await attempt(c => c.query('UPDATE pos_ready_note SET id = $2 WHERE id = $1', [note.id, randomUUID()]))).toMatch(/id of pos_ready_note is fixed/);
    expect(await attempt(c => c.query(`UPDATE pos_ready_note SET branch_id = 'x' WHERE id = $1`, [note.id]))).toMatch(/branch_id of pos_ready_note is fixed/);
  });

  it('pos_order remarks: 140 accepted; 141, a leading space or a new line refused; never updated (owner role too)', async () => {
    for (const field of ['kitchen_remark', 'bill_remark']) {
      const check = field === 'kitchen_remark' ? /^pos_order_kitchen_remark_text/ : /^pos_order_bill_remark_text/;
      expect(await insert({ [field]: 'x'.repeat(140) })).toBeNull();
      expect(await insert({ [field]: 'x'.repeat(141) })).toMatch(check);
      expect(await insert({ [field]: ' Kam mirch' })).toMatch(check);
      expect(await insert({ [field]: 'Kam\nmirch' })).toMatch(check);
      expect(await insert({ [field]: '' })).toMatch(check);
    }
    const withRemarks = await f.send('Cashier', takeaway({ kitchen_remark: 'Kam mirch', bill_remark: 'Party' }));
    const plain = await f.send('Cashier', takeaway());
    const refused = /Order remarks are written when the order is sent and never change/;
    expect(await attempt(c => c.query(`UPDATE pos_order SET kitchen_remark = 'Jaldi' WHERE id = $1`, [withRemarks.id]))).toMatch(refused);
    expect(await attempt(c => c.query('UPDATE pos_order SET bill_remark = NULL WHERE id = $1', [withRemarks.id]))).toMatch(refused);
    expect(await attempt(c => c.query(`UPDATE pos_order SET kitchen_remark = 'Jaldi' WHERE id = $1`, [plain.id]))).toMatch(refused);
    // The same values written again are not a change.
    expect(await attempt(c => c.query('UPDATE pos_order SET kitchen_remark = kitchen_remark WHERE id = $1', [withRemarks.id]))).toBeNull();
  });

  it('runtime grants: inserts the remarks, never updates them; ready notes without branch change or delete', async () => {
    const order = await f.send('Cashier', takeaway({ kitchen_remark: 'Kam mirch' }));
    await expect(h.runtime.query(`UPDATE pos_order SET kitchen_remark = 'x' WHERE id = $1`, [order.id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query(`UPDATE pos_order SET bill_remark = 'x' WHERE id = $1`, [order.id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query(`UPDATE pos_ready_note SET branch_id = 'x' WHERE id = $1`, [note.id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query('DELETE FROM pos_ready_note WHERE id = $1', [note.id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query('TRUNCATE pos_ready_note')).rejects.toThrow(/permission denied/);
    const grants = (await h.admin.query(`SELECT table_name, column_name, privilege_type FROM information_schema.column_privileges
      WHERE grantee = $1 AND ((table_name = 'pos_order' AND column_name IN ('kitchen_remark', 'bill_remark')) OR table_name = 'pos_ready_note')
      ORDER BY 1, 2, 3`, [h.role])).rows.map(r => `${r.table_name}.${r.column_name} ${r.privilege_type}`);
    expect(grants).toEqual([
      'pos_order.bill_remark INSERT', 'pos_order.bill_remark SELECT', 'pos_order.kitchen_remark INSERT', 'pos_order.kitchen_remark SELECT',
      'pos_ready_note.active SELECT', 'pos_ready_note.active UPDATE', 'pos_ready_note.branch_id INSERT', 'pos_ready_note.branch_id SELECT',
      'pos_ready_note.created_at SELECT', 'pos_ready_note.id INSERT', 'pos_ready_note.id SELECT', 'pos_ready_note.name INSERT',
      'pos_ready_note.name SELECT', 'pos_ready_note.name UPDATE', 'pos_ready_note.name_ur INSERT', 'pos_ready_note.name_ur SELECT',
      'pos_ready_note.name_ur UPDATE', 'pos_ready_note.sort_order INSERT', 'pos_ready_note.sort_order SELECT', 'pos_ready_note.sort_order UPDATE',
      'pos_ready_note.updated_at SELECT',
    ]);
  });

  it('menu_audit: a READY_NOTE row has no menu version', async () => {
    const audit = (version: string | null) => attempt(c => c.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role,
        menu_version, after_data) VALUES ($1, $2, 'READY_NOTE', $3, 'CREATE', 'u', 'OWNER', $4, '{}')`, [randomUUID(), BRANCH, note.id, version]));
    expect(await audit('1')).toMatch(/^menu_audit_version/);
    expect(await audit(null)).toBeNull();
  });
});

describe('migration 202612260010 Down', () => {
  it('fresh run, re-run no-op; refuses with a note, a kitchen or bill remark, a READY_NOTE audit row; otherwise restores 1.4 exactly', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir15down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'A ' || table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const refused = /Rollback of slice 1\.5 refused/;
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir15-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612260010')) copyFileSync(join('migrations', file), join(mainDir, file));
    /** Rows inserted as the owner (the commit-time order state check and the no-delete guards set aside for the fixture only). */
    const asOwner = async (sql: string, params: unknown[], triggers: [string, string][] = []) => {
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        for (const [table, trigger] of triggers) await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
        await client.query(sql, params);
        for (const [table, trigger] of triggers) await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema, undefined, mainDir);
      const before = await shape();
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_15);
      const full = await shape();
      expect(full).toContain('A pos_order.kitchen_remark');
      expect(full).toContain('A pos_order.bill_remark');
      expect(full).toContain('A pos_ready_note.name_ur');
      await runAuthoritativeMigrate(connectionString, schema, LAST_15);
      expect(await shape()).toEqual(full);

      const user = randomUUID();
      const counter = randomUUID();
      const table = randomUUID();
      const dayId = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'down.owner', 'Owner', 'OWNER', 'b1', 'scrypt$1$1$1$AAAA$AAAA')`, [user]);
      await admin.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, 'b1', 'C1')`, [counter]);
      await admin.query(`INSERT INTO pos_table (id, branch_id, name) VALUES ($1, 'b1', 'T1')`, [table]);
      await admin.query(`INSERT INTO pos_business_day (id, branch_id, business_date, opened_by) VALUES ($1, 'b1', '2026-12-18', $2)`, [dayId, user]);
      const orderSql = `INSERT INTO pos_order (id, branch_id, order_number, business_day_id, token_no, order_type, pos_table_id, pos_counter_id, taken_by,
        items_total, kitchen_remark, bill_remark) VALUES ($1, 'b1', $2, $3, NULL, 'DINE_IN', $4, $5, $6, 0, $7, $8)`;
      const removeOrders = () => asOwner('DELETE FROM pos_order', [], [['pos_order', 'pos_order_no_delete']]);
      const kinds: { label: string; add: () => Promise<void>; remove: () => Promise<void> }[] = [
        {
          label: 'ready note',
          add: () => asOwner(`INSERT INTO pos_ready_note (id, branch_id, name) VALUES ($1, 'b1', 'Kam mirch')`, [randomUUID()]),
          remove: () => asOwner('DELETE FROM pos_ready_note', [], [['pos_ready_note', 'pos_ready_note_no_delete']]),
        },
        {
          label: 'kitchen remark',
          add: () => asOwner(orderSql, [randomUUID(), 1, dayId, table, counter, user, 'Kam mirch', null], [['pos_order', 'pos_order_state']]),
          remove: removeOrders,
        },
        {
          label: 'bill remark',
          add: () => asOwner(orderSql, [randomUUID(), 2, dayId, table, counter, user, null, 'Party'], [['pos_order', 'pos_order_state']]),
          remove: removeOrders,
        },
        {
          label: 'READY_NOTE audit row',
          add: () => asOwner(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, after_data)
            VALUES ($1, 'b1', 'READY_NOTE', $1, 'CREATE', 'u', 'OWNER', '{}')`, [randomUUID()]),
          remove: () => asOwner('DELETE FROM menu_audit', [], [['menu_audit', 'menu_audit_immutable']]),
        },
      ];
      for (const kind of kinds) {
        await kind.add();
        const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
        expect({ kind: kind.label, refused: refused.test(error ?? '') }).toEqual({ kind: kind.label, refused: true });
        expect(await shape()).toEqual(full);
        await kind.remove();
      }
      // An order without remarks (an order of before 1.5) and a WAITER audit row do not block it.
      await asOwner(orderSql, [randomUUID(), 3, dayId, table, counter, user, null, null], [['pos_order', 'pos_order_state']]);
      await asOwner(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, after_data)
        VALUES ($1, 'b1', 'WAITER', $1, 'CREATE', 'u', 'OWNER', '{}')`, [randomUUID()]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, LAST_15);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 240_000);

  it('refuses while the harness schema holds ready notes and order remarks', async () => {
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST_15);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 1\.5 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'kitchen_remark'`, [h.schema])).toBe(1);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
  }, 120_000);
});
