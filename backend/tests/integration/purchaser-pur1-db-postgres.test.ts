import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES } from '../../src/identity/domain/user.js';
import { INVENTORY_EVENTS } from '../../src/inventory/domain/events.js';
import { PURCHASE_ORDER_AUDIT_ACTIONS } from '../../src/inventory/persistence/purchase-order-audit.js';
import { LIVE_TOPICS } from '../../src/platform/live/visibility.js';
import { ENTITY_TYPES } from '../../src/platform/outbox/outbox-writer.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * PUR-1 database rules (docs/engineering/pur-1-contract.md 2.2, 2.6, 14.1):
 * the values test over every migration (MAJOR-4, X-1), the guards as the
 * runtime role (MINOR-4, MINOR-5, MAJOR-1, MINOR-3, MINOR-10, O-3), the live
 * row allowlists (N-6), READ COMMITTED only for photos (N-2), the PO
 * order-date lock in both lock orders (N-7), Down with an exact restore and
 * its refusals (X-1, MINOR-11) and schema isolation.
 */
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const execFileAsync = promisify(execFile);
/** node-pg-migrate's `up N`: every migration before PUR-1. */
const PREVIOUS = String(readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < '202612170010').length);
const BRANCH = 'b1';
const PUR1_MIGRATION = '202612170010_purchaser_pur1';

async function dump(schema: string): Promise<string> {
  const { stdout } = await execFileAsync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', '-n', schema, '-d', connectionString!],
    { maxBuffer: 64 * 1024 * 1024 });
  return stdout.replaceAll(schema, 'SCHEMA').split('\n').filter(line => !line.startsWith('-- Dumped') && !line.startsWith('\\restrict') && !line.startsWith('\\unrestrict')).join('\n');
}
const seeds = async (pool: Pool) => (await pool.query('SELECT role, permission_code FROM role_permission ORDER BY 1, 2')).rows;

describe('PUR-1 database (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `pur1db_${suffix}`;
  const role = `pur1db_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 4 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 6 });
  const ids: Record<string, string> = {};
  const user = async (name: string, userRole: string, branch = BRANCH) => {
    const id = randomUUID();
    await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, $2, $3, $4, $5, 'scrypt$1$1$1$YQ==$YQ==')`,
      [id, `${name.toLowerCase()}.${suffix.slice(0, 6)}`, name, userRole, branch]);
    ids[name] = id;
    return id;
  };
  let pack = '';
  let item = '';
  let brand = '';
  let supplier = '';
  /** An ISSUED PO with one line, assigned to `assignee` when given (as the runtime role). */
  async function po(assignee: string | null, orderDateOffset = 0): Promise<{ id: string; line: string }> {
    const id = randomUUID();
    await runtime.query(
      `INSERT INTO purchase_order (id, branch_id, supplier_id, order_date, assigned_purchaser_id, assigned_by)
       VALUES ($1, $2, $3, (now() AT TIME ZONE 'Asia/Karachi')::date + $4::int, $5, $6)`,
      [id, BRANCH, supplier, orderDateOffset, assignee, assignee ? ids.Manager : null]);
    const line = randomUUID();
    await runtime.query(`INSERT INTO purchase_order_line (id, purchase_order_id, revision, line_no, item_id, brand_id, pack_variant_id, ordered_quantity)
      VALUES ($1, $2, 1, 1, $3, $4, $5, 10)`, [line, id, item, brand, pack]);
    return { id, line };
  }
  /** A draft with total 10 (= one addLine with the defaults). */
  async function draft(poId: string, purchaser: string, dateOffset = 0, total = '10'): Promise<string> {
    const id = randomUUID();
    await runtime.query(`INSERT INTO purchaser_purchase (id, branch_id, purchase_order_id, purchaser_id, purchased_on, shop_name, no_bill, no_bill_reason, total)
      VALUES ($1, $2, $3, $4, (now() AT TIME ZONE 'Asia/Karachi')::date + $5::int, 'Bazaar', true, 'no slip', $6)`, [id, BRANCH, poId, purchaser, dateOffset, total]);
    return id;
  }
  const addLine = (purchase: string, poLine: string, revision = 1, quantity = '2', rate = '5') => runtime.query(
    `INSERT INTO purchaser_purchase_line (id, purchase_id, revision, line_no, purchase_order_line_id, pack_variant_id, quantity, rate, amount)
     VALUES ($1, $2, $3, 1, $4, $5, $6, $7, round($6::numeric * $7::numeric, 2))`, [randomUUID(), purchase, revision, poLine, pack, quantity, rate]);
  /**
   * Since PUR-2 (202612190010) a submitted cash purchase commits only with its
   * PURCHASE cash entry (R-100), as the PUR-1 submit code now writes it.
   */
  const cashEntry = async (client: Pick<PoolClient, 'query'>, purchase: string) => {
    await client.query(`INSERT INTO purchaser_account (purchaser_id, branch_id) SELECT purchaser_id, branch_id FROM purchaser_purchase WHERE id = $1
      ON CONFLICT (purchaser_id) DO NOTHING`, [purchase]);
    await client.query(`INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, purchase_id, recorded_by)
      SELECT gen_random_uuid(), branch_id, purchaser_id, 'PURCHASE', -total, purchased_on, id, purchaser_id FROM purchaser_purchase
      WHERE id = $1 AND status = 'SUBMITTED' AND payment = 'CASH' AND total > 0`, [purchase]);
  };
  const submit = async (purchase: string) => {
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE purchaser_purchase SET status = 'SUBMITTED' WHERE id = $1`, [purchase]);
      await cashEntry(client, purchase);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  let photoSeq = 0;
  async function photo(uploader: string, size = 1000, client: Pick<PoolClient, 'query'> = runtime, ext: 'jpg' | 'png' = 'jpg', type = 'image/jpeg'): Promise<string> {
    const id = randomUUID();
    photoSeq += 1;
    await client.query(`INSERT INTO purchaser_photo (id, branch_id, uploaded_by, request_key, media_type, size_bytes, original_size_bytes, width, height, sha256, storage_path)
      VALUES ($1, $2, $3, $4, $5, $6, $6, 10, 10, $7, $8)`,
    [id, BRANCH, uploader, `k${photoSeq}`, type, size, 'a'.repeat(64), `2026/12/${id}.${ext}`]);
    return id;
  }

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await user('Manager', 'MANAGER');
    await user('Aslam', 'PURCHASER');
    await user('Bilal', 'PURCHASER');
    await user('Keeper', 'STORE_KEEPER');
    const uom = (await admin.query(`SELECT id FROM uom_master WHERE name = 'TIN'`)).rows[0].id;
    const kg = (await admin.query(`SELECT id FROM uom_master WHERE name = 'KG'`)).rows[0]?.id ?? uom;
    item = randomUUID(); brand = randomUUID(); pack = randomUUID(); supplier = randomUUID();
    await admin.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, $2, 'Rice', 'RAW_MATERIAL', $3, 'Generic')`, [item, BRANCH, kg]);
    await admin.query(`INSERT INTO brand_master (id, name) VALUES ($1, $2)`, [brand, `Brand ${suffix.slice(0, 6)}`]);
    await admin.query(`INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor) VALUES ($1, $2, $3, $4, 20)`, [pack, item, brand, uom]);
    await admin.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, $2, 'CREDIT')`, [supplier, `Supplier ${suffix.slice(0, 6)}`]);
  }, 120_000);
  afterAll(async () => {
    await runtime.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`);
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
  });

  it('every value the code uses exists after all migrations; every role column allowing CASHIER allows PURCHASER (14.1 item 2, X-1)', async () => {
    const list = async (conname: string) => {
      const def = (await admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = $1 AND connamespace = $2::regnamespace`,
        [conname, schema])).rows[0].d as string;
      return [...def.matchAll(/'([^']+)'::text/g)].map(m => m[1]!);
    };
    const missing = (values: readonly string[], allowed: string[]) => values.filter(v => !allowed.includes(v));
    expect(missing(ROLES, await list('app_user_role_check'))).toEqual([]);
    expect(missing(ROLES.filter(r => r !== 'OWNER'), await list('role_permission_role_check'))).toEqual([]);
    expect(missing(PURCHASE_ORDER_AUDIT_ACTIONS, await list('purchase_order_audit_action_check'))).toEqual([]);
    expect(missing([...LIVE_TOPICS, 'BULK'], await list('data_change_entity_type_check'))).toEqual([]);
    const eventEntities = [...new Set([...Object.values(INVENTORY_EVENTS).map(e => e.entityType), 'PURCHASER_PURCHASE', 'POS_CREDIT_REQUEST'])];
    for (const conname of ['outbox_event_entity_type_check', 'notification_entity_type_check', 'notification_action_entity_type_check']) {
      expect({ conname, missing: missing(ENTITY_TYPES, await list(conname)) }).toEqual({ conname, missing: [] });
      expect({ conname, missing: missing(eventEntities, await list(conname)) }).toEqual({ conname, missing: [] });
    }
    const roleLists = (await admin.query(`
      SELECT con.conrelid::regclass::text AS tbl, a.attname AS col, pg_get_constraintdef(con.oid) AS def
      FROM pg_constraint con JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
      WHERE con.connamespace = $1::regnamespace AND con.contype = 'c' AND cardinality(con.conkey) = 1 AND a.attname LIKE '%\\_role'
        AND pg_get_constraintdef(con.oid) LIKE '%''CASHIER''%'`, [schema])).rows;
    expect(roleLists.length).toBeGreaterThanOrEqual(20);
    expect(roleLists.filter(r => !r.def.includes(`'PURCHASER'`)).map(r => `${r.tbl}.${r.col}`)).toEqual([]);
  });

  it('as the runtime role: assignment, insert, draft save and submit guards (R-90, R-97, MINOR-4, MINOR-5, O-3)', async () => {
    await expect(po(ids.Keeper!)).rejects.toThrow(/only be assigned to an active Purchaser of its branch/);
    const other = await user('Remote', 'PURCHASER', 'b2');
    await expect(po(other)).rejects.toThrow(/active Purchaser of its branch/);
    const unassigned = await po(null);
    await expect(draft(unassigned.id, ids.Aslam!)).rejects.toThrow(/assigned to the purchaser/);
    const a = await po(ids.Aslam!, -5);
    const stamped = (await admin.query('SELECT assigned_at FROM purchase_order WHERE id = $1', [a.id])).rows[0].assigned_at;
    expect(stamped).toBeInstanceOf(Date);
    await expect(runtime.query('UPDATE purchaser_purchase SET purchase_number = $1', ['PUR-X'])).rejects.toThrow(/permission denied/);
    const d = await draft(a.id, ids.Aslam!);
    expect((await admin.query('SELECT purchase_number FROM purchaser_purchase WHERE id = $1', [d])).rows[0].purchase_number).toMatch(/^PUR-\d{6,}$/);
    await addLine(d, a.line);
    // Submit date window (today - 2 ... today) and the PO floor.
    for (const [offset, ok] of [[-3, false], [1, false], [-2, true]] as const) {
      const p = await draft(a.id, ids.Aslam!, offset);
      await addLine(p, a.line);
      if (ok) await submit(p);
      else await expect(submit(p)).rejects.toThrow(/today or at most 2 days ago/);
    }
    const young = await po(ids.Aslam!, -1);
    const early = await draft(young.id, ids.Aslam!, -2);
    await addLine(early, young.line);
    await expect(submit(early)).rejects.toThrow(/before the purchase order date/);
    // Wrong total, no line, no photo without the tick.
    const t = await draft(a.id, ids.Aslam!, 0, '11');
    await addLine(t, a.line);
    await expect(submit(t)).rejects.toThrow(/sum of its line amounts/);
    const empty = await draft(a.id, ids.Aslam!, 0, '0');
    await expect(submit(empty)).rejects.toThrow(/at least one line/);
    const photoless = await draft(a.id, ids.Aslam!);
    await addLine(photoless, a.line);
    await expect(runtime.query(`UPDATE purchaser_purchase SET no_bill = false, no_bill_reason = NULL, revision = 2 WHERE id = $1`, [photoless])).resolves.toBeDefined();
    await addLine(photoless, a.line, 2);
    await expect(submit(photoless)).rejects.toThrow(/needs a bill photo/);
    // MINOR-5: a draft save after reassignment or once the PO is final is refused; a discard is allowed.
    const s = await draft(a.id, ids.Aslam!);
    await runtime.query('UPDATE purchase_order SET assigned_purchaser_id = $2, assigned_by = $3 WHERE id = $1', [a.id, ids.Bilal, ids.Manager]);
    await expect(runtime.query('UPDATE purchaser_purchase SET revision = 2 WHERE id = $1', [s])).rejects.toThrow(/assigned to the purchaser/);
    await expect(submit(d)).rejects.toThrow(/assigned to the purchaser/);
    await runtime.query(`UPDATE purchaser_purchase SET status = 'CANCELLED', cancelled_by = $2 WHERE id = $1`, [s, ids.Aslam]);
    // A submitted purchase never changes content; no way back to DRAFT; delete refused.
    const sub = (await admin.query(`SELECT id FROM purchaser_purchase WHERE status = 'SUBMITTED' LIMIT 1`)).rows[0].id;
    await expect(runtime.query(`UPDATE purchaser_purchase SET note = 'x' WHERE id = $1`, [sub])).rejects.toThrow(/changes only by being received or cancelled/);
    await expect(runtime.query(`UPDATE purchaser_purchase SET status = 'DRAFT' WHERE id = $1`, [sub])).rejects.toThrow(/cannot become DRAFT|changes nothing else/);
    await expect(runtime.query(`DELETE FROM purchaser_purchase WHERE id = $1`, [sub])).rejects.toThrow(/permission denied/);
    await expect(admin.query(`DELETE FROM purchaser_purchase WHERE id = $1`, [sub])).rejects.toThrow(/never deleted/);
    await expect(runtime.query(`UPDATE purchaser_purchase SET status = 'CANCELLED', cancelled_by = $2 WHERE id = $1`, [sub, ids.Aslam])).rejects.toThrow(/purchaser_purchase_state/);
  });

  it('free text refuses controls, separators and bidi controls (MINOR-10, PKQ-78)', async () => {
    const a = await po(ids.Aslam!);
    for (const bad of ['Shop\u202ex', 'Shop\u2066x', 'Shop\u2028x', 'Shop\u061cx', 'Shop\nx']) {
      await expect(runtime.query(`INSERT INTO purchaser_purchase (id, branch_id, purchase_order_id, purchaser_id, purchased_on, shop_name)
        VALUES ($1, $2, $3, $4, now()::date, $5)`, [randomUUID(), BRANCH, a.id, ids.Aslam, bad])).rejects.toThrow(/plain_text/);
    }
    await runtime.query(`UPDATE item_master SET name_ur = $2 WHERE id = $1`, [item, 'چاول\u200c\u200f']);
    for (const bad of [' چاول', '', 'چ\u202e', 'چ\u2067', 'چ\u061c', 'چ\u0085', 'x'.repeat(121)]) {
      await expect(runtime.query(`UPDATE item_master SET name_ur = $2 WHERE id = $1`, [item, bad])).rejects.toThrow(/item_master_name_ur_text/);
    }
    await runtime.query(`UPDATE item_master SET name_ur = NULL WHERE id = $1`, [item]);
  });

  it('photos: type = extension, 8 attached per purchase, the uploader\'s 150 MiB per 24 h, READ COMMITTED only (MAJOR-1, MINOR-3, N-2)', async () => {
    await expect(photo(ids.Aslam!, 1000, runtime, 'png', 'image/jpeg')).rejects.toThrow(/extension_is_type/);
    await expect(photo(ids.Aslam!, 5_242_881)).rejects.toThrow(/check/);
    const a = await po(ids.Aslam!);
    const d = await draft(a.id, ids.Aslam!);
    const photos = [];
    for (let i = 0; i < 9; i += 1) photos.push(await photo(ids.Aslam!));
    for (const p of photos.slice(0, 8)) await runtime.query('UPDATE purchaser_photo SET purchase_id = $1 WHERE id = $2', [d, p]);
    await expect(runtime.query('UPDATE purchaser_photo SET purchase_id = $1 WHERE id = $2', [d, photos[8]])).rejects.toThrow(/at most 8 photos/);
    await expect(runtime.query('UPDATE purchaser_photo SET purchase_id = NULL WHERE id = $1', [photos[0]])).rejects.toThrow(/attached once/);
    await expect(runtime.query(`UPDATE purchaser_photo SET sha256 = $2 WHERE id = $1`, [photos[0], 'b'.repeat(64)])).rejects.toThrow(/permission denied/);
    const other = await draft(a.id, ids.Aslam!);
    await expect(runtime.query('UPDATE purchaser_photo SET purchase_id = $1 WHERE id = $2', [other, photos[8]])).resolves.toBeDefined();
    const bilalsPo = await po(ids.Bilal!);
    const bilals = await draft(bilalsPo.id, ids.Bilal!);
    await expect(runtime.query('UPDATE purchaser_photo SET purchase_id = $1 WHERE id = $2', [bilals, await photo(ids.Aslam!)])).rejects.toThrow(/by its uploader to his own draft/);
    // 150 MiB: 30 x 5 MiB, then one byte more is refused; another uploader is unaffected.
    const heavy = await user('Heavy', 'PURCHASER');
    for (let i = 0; i < 30; i += 1) await photo(heavy, 5_242_880);
    await expect(photo(heavy, 1)).rejects.toThrow(/150 MiB/);
    await photo(ids.Bilal!, 5_242_880);
    // N-2: REPEATABLE READ and SERIALIZABLE refused, READ COMMITTED allowed.
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
      const client = await runtime.connect();
      try {
        await client.query(`BEGIN ISOLATION LEVEL ${level}`);
        await expect(photo(ids.Bilal!, 10, client)).rejects.toThrow(/READ COMMITTED/);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
  });

  it('live rows: exact allowlists for both purchaser types, scalars only, a former assignee only the PO id (N-6, MINOR-9)', async () => {
    const a = await po(ids.Aslam!);
    const d = await draft(a.id, ids.Aslam!);
    await addLine(d, a.line);
    await submit(d);
    const row = {
      id: d, purchase_number: 'PUR-000001', purchase_order_id: a.id, po_number: 'PO-1', purchaser_id: ids.Aslam, purchaser_name: 'A',
      shop_name: 'Bazaar', shop_typed: true, purchased_on: '2026-12-13', back_dated: false, status: 'SUBMITTED', no_bill: true,
      line_count: 1, photo_count: 0, submitted_at: '2026-12-13T00:00:00Z', received_at: null, live_version: '1',
    };
    let seq = 1000;
    const write = (type: string, key: string, entity: string, userId: string, fields: Record<string, unknown>, permission: string) => runtime.query(
      `INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op, fields, home_node, user_id)
       VALUES ($1, $2, $3, $4, '{}', $5, 1, $6, 'UPSERT', $7::jsonb, 'main', $8)
       ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE SET fields = EXCLUDED.fields, seq = EXCLUDED.seq`,
      [BRANCH, type, key, entity, permission, (seq += 1), JSON.stringify(fields), userId]);
    const purchase = (fields: Record<string, unknown>) => write('PURCHASER_PURCHASE', d, d, ids.Aslam!, fields, 'purchaser.purchase.view_all');
    await purchase(row);
    for (const extra of [{ total: '10.00' }, { no_bill_reason: 'x' }, { rate: '5' }, { lines: [] }, { note: 'x' }]) {
      await expect(purchase({ ...row, ...extra })).rejects.toThrow(/exactly the fields|nested/);
    }
    const { back_dated: _drop, ...missing } = row;
    void _drop;
    await expect(purchase(missing)).rejects.toThrow(/exactly the fields/);
    await expect(purchase({ ...row, shop_name: { a: 1 } })).rejects.toThrow(/nested/);
    const assignee = { purchase_order_id: a.id, po_number: 'PO-1', supplier_name: 'S', order_date: '2026-12-13', status: 'ISSUED', assigned: true,
      line_count: 1, open_line_count: 1, assigned_at: '2026-12-13T00:00:00Z', live_version: '1' };
    const order = (userId: string, fields: Record<string, unknown>) => write('PURCHASER_PO', `${a.id}:${userId}`, a.id, userId, fields, 'purchaser.po.view');
    await order(ids.Aslam!, assignee);
    await expect(order(ids.Aslam!, { ...assignee, extra: 1 })).rejects.toThrow(/exactly the fields/);
    await expect(order(ids.Aslam!, { ...assignee, assigned: false })).rejects.toThrow(/assigned/);
    await order(ids.Bilal!, { purchase_order_id: a.id, assigned: false, live_version: '1' });
    await expect(order(ids.Bilal!, { purchase_order_id: a.id, assigned: false, live_version: '1', po_number: 'PO-1' })).rejects.toThrow(/only the purchase order id/);
    await expect(order(ids.Bilal!, { ...assignee })).rejects.toThrow(/exactly when its user is the assignee/);
    const draftOnly = await draft(a.id, ids.Aslam!);
    await expect(write('PURCHASER_PURCHASE', draftOnly, draftOnly, ids.Aslam!, { ...row, id: draftOnly }, 'purchaser.purchase.view_all')).rejects.toThrow(/submitted purchase/);
  });

  it('the PO order date is locked once a purchase is SUBMITTED, in both lock orders (N-7)', async () => {
    const a = await po(ids.Aslam!, -1);
    const d = await draft(a.id, ids.Aslam!);
    await addLine(d, a.line);
    await runtime.query(`UPDATE purchase_order SET order_date = order_date - 1 WHERE id = $1`, [a.id]);
    // A submit holds the PO FOR SHARE: the date edit waits, then is refused.
    const one = await runtime.connect();
    const two = await runtime.connect();
    try {
      await one.query('BEGIN');
      await one.query(`UPDATE purchaser_purchase SET status = 'SUBMITTED' WHERE id = $1`, [d]);
      await cashEntry(one, d);
      await two.query('BEGIN');
      await two.query(`SET LOCAL lock_timeout = '5s'`);
      const edit = two.query(`UPDATE purchase_order SET order_date = order_date + 1 WHERE id = $1`, [a.id]);
      const outcome = edit.then(() => 'done', (e: Error) => e.message);
      await new Promise(resolve => setTimeout(resolve, 200));
      await one.query('COMMIT');
      expect(await outcome).toMatch(/order date of a purchase order with submitted purchaser purchases cannot change/);
      await two.query('ROLLBACK');
      // An edit holds FOR UPDATE: a submit waits, then sees the new date.
      const b = await po(ids.Aslam!, -1);
      const e = await draft(b.id, ids.Aslam!, -1);
      await addLine(e, b.line);
      await one.query('BEGIN');
      await one.query(`UPDATE purchase_order SET order_date = order_date + 1 WHERE id = $1`, [b.id]);
      await two.query('BEGIN');
      const sub = two.query(`UPDATE purchaser_purchase SET status = 'SUBMITTED' WHERE id = $1`, [e]).then(() => 'done', (x: Error) => x.message);
      await new Promise(resolve => setTimeout(resolve, 200));
      await one.query('COMMIT');
      expect(await sub).toMatch(/cannot be before the purchase order date/);
      await two.query('ROLLBACK');
    } finally {
      one.release();
      two.release();
    }
    // Only drafts / cancelled: the date may change.
    const c = await po(ids.Aslam!, -1);
    await draft(c.id, ids.Aslam!);
    await runtime.query(`UPDATE purchase_order SET order_date = order_date - 1 WHERE id = $1`, [c.id]);
  });

  it('Down: refuses while PUR-1 data exists; on an empty database restores the schema exactly; Up again; schema isolation (2.6, X-1)', async () => {
    const make = async (name: string, upTo?: string) => {
      const s = `${name}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      await admin.query(`CREATE SCHEMA ${s}`);
      await runAuthoritativeMigrate(connectionString, s, upTo);
      return s;
    };
    const before = await dump(schema);
    const base = await make('pur1base', PREVIOUS);
    const full = await make('pur1full');
    // Later slices (PUR-2, POS-5 onwards) roll back first; their Down has no data to refuse here.
    await runAuthoritativeMigrateDownTo(connectionString, full, PUR1_MIGRATION);
    const pool = new Pool({ connectionString, options: `-c search_path=${full}`, max: 2 });
    const basePool = new Pool({ connectionString, options: `-c search_path=${base}`, max: 2 });
    try {
      const refuse = async (setup: string, undo: string, message: RegExp) => {
        await pool.query(setup);
        await expect(runAuthoritativeMigrateDown(connectionString, full)).rejects.toThrow(message);
        await pool.query(undo);
      };
      const owner = randomUUID();
      await pool.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ('${owner}', 'o.${owner.slice(0, 6)}', 'O', 'OWNER', 'b', 'scrypt$1$1$1$YQ==$YQ==')`);
      const item2 = randomUUID();
      const kg = (await pool.query(`SELECT id FROM uom_master LIMIT 1`)).rows[0].id;
      await pool.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ('${item2}', 'b', 'Salt', 'RAW_MATERIAL', '${kg}', 'G')`);
      await refuse(`UPDATE item_master SET name_ur = 'نمک' WHERE id = '${item2}'`, `UPDATE item_master SET name_ur = NULL`, /items have Urdu names/);
      const purchaser = randomUUID();
      await refuse(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ('${purchaser}', 'p.${purchaser.slice(0, 6)}', 'P', 'PURCHASER', 'b', 'scrypt$1$1$1$YQ==$YQ==')`,
        `SET session_replication_role = replica; DELETE FROM app_user WHERE id = '${purchaser}'; SET session_replication_role = origin`, /Purchaser users exist/);
      await refuse(`SET session_replication_role = replica; INSERT INTO uom_audit (id, uom_id, branch_id, actor_id, actor_role, action, after_data)
          SELECT gen_random_uuid(), id, 'b', 'x', 'PURCHASER', 'CREATE', '{}'::jsonb FROM uom_master LIMIT 1; SET session_replication_role = origin`,
        `SET session_replication_role = replica; DELETE FROM uom_audit WHERE actor_role = 'PURCHASER'; SET session_replication_role = origin`, /uom_audit.actor_role has rows written by a Purchaser/);
      // A role column without any CHECK is covered by the %_role scan (X-1).
      await refuse(`ALTER TABLE uom_audit ADD COLUMN approver_role text; SET session_replication_role = replica;
          INSERT INTO uom_audit (id, uom_id, branch_id, actor_id, actor_role, action, after_data, approver_role)
          SELECT gen_random_uuid(), id, 'b', 'x', 'OWNER', 'CREATE', '{}'::jsonb, 'PURCHASER' FROM uom_master LIMIT 1; SET session_replication_role = origin`,
        `SET session_replication_role = replica; DELETE FROM uom_audit WHERE approver_role = 'PURCHASER'; SET session_replication_role = origin; ALTER TABLE uom_audit DROP COLUMN approver_role`,
        /approver_role has rows written by a Purchaser/);
      await refuse(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ('${owner}', 'po.assign', 'DENY', '${owner}')`,
        `DELETE FROM user_permission_override`, /per-user overrides of PUR-1 permissions/);
      await pool.query(`SET session_replication_role = replica; DELETE FROM item_master WHERE id = '${item2}'; DELETE FROM app_user WHERE id = '${owner}'; SET session_replication_role = origin`);
      // Exact restore on the empty database, then Up again.
      await runAuthoritativeMigrateDown(connectionString, full);
      expect((await dump(full)).replaceAll(full, 'SCHEMA')).toBe((await dump(base)).replaceAll(base, 'SCHEMA'));
      expect(await seeds(pool)).toEqual(await seeds(basePool));
      await runAuthoritativeMigrate(connectionString, full, PUR1_MIGRATION);
      expect((await pool.query(`SELECT count(*)::int AS n FROM role_permission WHERE role = 'PURCHASER'`)).rows[0].n).toBe(4);
      // Schema isolation: the main test schema (with PUR-1 and data) is byte-identical after the other schema's up / down / up.
      expect(await dump(schema)).toBe(before);
    } finally {
      await pool.end();
      await basePool.end();
      await admin.query(`DROP SCHEMA ${base} CASCADE`);
      await admin.query(`DROP SCHEMA ${full} CASCADE`);
    }
  }, 240_000);
});
