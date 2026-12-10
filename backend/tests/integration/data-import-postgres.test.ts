import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { PgImportRepository } from '../../src/data-import/persistence/pg-import-repository.js';
import { assertDemoDatabaseName, assertOnlyDemoData, DemoLoadRefused, loadDemoData } from '../../src/data-import/demo-load.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { effectivePermissions, GRANTABLE_CODES } from '../../src/identity/domain/permissions.js';
import { PgItemRepository } from '../../src/inventory/persistence/pg-item-repository.js';
import { PgUomRepository } from '../../src/inventory/persistence/pg-uom-repository.js';
import { PgBrandRepository } from '../../src/inventory/persistence/pg-brand-repository.js';
import { PgPackVariantRepository } from '../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgSupplierRepository } from '../../src/inventory/persistence/pg-supplier-repository.js';
import { PgPurchaseRecordRepository } from '../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgStockLocationRepository } from '../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { PgGoodsReceiptRepository } from '../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgPurchaseOrderRepository } from '../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgStockTransferRepository } from '../../src/inventory/persistence/pg-stock-transfer-repository.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const execFileAsync = promisify(execFile);

describe('ADR-0017 D-01 data import (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `import_test_${suffix}`;
  const role = `import_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 8 });
  let current: AuthContext | null = null;
  const appOn = (pool: Pool) => buildApp({
    repository: new PgItemRepository(pool), uomRepository: new PgUomRepository(pool), brandRepository: new PgBrandRepository(pool),
    packVariantRepository: new PgPackVariantRepository(pool), supplierRepository: new PgSupplierRepository(pool),
    purchaseRecordRepository: new PgPurchaseRecordRepository(pool), stockLocationRepository: new PgStockLocationRepository(pool),
    stockRepository: new PgStockRepository(pool), goodsReceiptRepository: new PgGoodsReceiptRepository(pool),
    purchaseOrderRepository: new PgPurchaseOrderRepository(pool), stockTransferRepository: new PgStockTransferRepository(pool),
    importRepository: new PgImportRepository(pool),
    authProvider: async () => current,
  });
  const app = appOn(runtime);
  const ownerIn = (branchId: string) => withRoleDefaults({ userId: `owner-${branchId}`, role: 'OWNER', branchId });
  const count = async (table: string, where = 'true', params: unknown[] = []) =>
    Number((await admin.query(`SELECT count(*) FROM ${table} WHERE ${where}`, params)).rows[0].count);
  const tag = () => randomUUID().slice(0, 8);

  async function previewAs(auth: AuthContext, kind: string, csv: string) {
    current = auth;
    return app.inject({ method: 'POST', url: '/api/admin/imports/preview', payload: { kind, file_name: `${kind}.csv`, csv } });
  }
  async function commitAs(auth: AuthContext, kind: string, csv: string, checksum: string, confirmed_rows?: number[]) {
    current = auth;
    return app.inject({
      method: 'POST', url: '/api/admin/imports/commit',
      payload: { kind, file_name: `${kind}.csv`, csv, checksum, ...(confirmed_rows ? { confirmed_rows } : {}) },
    });
  }
  /** Preview, expect the statuses, commit, expect 201. Returns the batch. */
  async function importFile(auth: AuthContext, kind: string, csv: string, expected: string[]) {
    const preview = await previewAs(auth, kind, csv);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().rows.map((r: { status: string }) => r.status)).toEqual(expected);
    const committed = await commitAs(auth, kind, csv, preview.json().checksum);
    expect(committed.statusCode, committed.body).toBe(201);
    return committed.json();
  }

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
  });
  afterAll(async () => { await app.close(); await runtime.end(); await admin.end(); });

  it('imports every kind in order through the services, with their normal audit rows and one import_batch row each', async () => {
    const t = tag();
    const owner = ownerIn(`branch-flow-${t}`);
    const audits = ['uom_audit', 'brand_audit', 'supplier_audit', 'stock_location_audit', 'inventory_audit', 'pack_variant_audit', 'stock_movement_audit'];
    const auditBefore = await Promise.all(audits.map(table => count(table)));

    const units = await importFile(owner, 'units', `name,unit_type\nKG,WEIGHT\nBunch ${t},count\n`, ['ALREADY_EXISTS', 'NEW']);
    expect(units).toMatchObject({ kind: 'units', rows_total: 2, rows_new: 1, rows_skipped: 1, actor_user_id: owner.userId, branch_id: owner.branchId });
    await importFile(owner, 'brands', `name\nGeneric / No Brand\nمہک ${t}\nShahi ${t}\n`, ['ALREADY_EXISTS', 'NEW', 'NEW']);
    await importFile(owner, 'suppliers', `name,contact,type\n"Akbari ${t}","0300-0000001, Shop 12",CREDIT\nSabz ${t},,cash\n`, ['NEW', 'NEW']);
    await importFile(owner, 'locations', 'name,location_type,parent\nMain Store,STORE,\nUpper Kitchen,KITCHEN,\nMain Freezer,FREEZER,Main Store\n', ['NEW', 'NEW', 'NEW']);
    await importFile(owner, 'items', [
      'item_name,primary_item_type,base_uom,brand',
      'Basmati Rice,RAW_MATERIAL,kg,Generic / No Brand',
      `ہرا دھنیا,RAW_MATERIAL,Bunch ${t},Generic / No Brand`,
      'Chicken,RAW_MATERIAL,KG,Generic / No Brand',
    ].join('\n'), ['NEW', 'NEW', 'NEW']);
    const items = (await admin.query('SELECT item_code, item_name FROM item_master WHERE branch_id = $1 ORDER BY item_code', [owner.branchId])).rows;
    expect(items.map(i => i.item_name)).toEqual(['Basmati Rice', 'ہرا دھنیا', 'Chicken']);
    await importFile(owner, 'pack_variants', [
      'item,brand,pack_unit,conversion_factor',
      `Basmati Rice,Shahi ${t},BAG,25`,
      `${items[0].item_code},Shahi ${t},BAG,5`,
      `ہرا دھنیا,مہک ${t},PACKET,10`,
    ].join('\n'), ['NEW', 'NEW', 'NEW']);
    await importFile(owner, 'opening_stock', [
      'item,location,quantity',
      'Basmati Rice,Main Store,250',
      'Chicken,Main Freezer,40.5',
      `ہرا دھنیا,Upper Kitchen,12`,
    ].join('\n'), ['NEW', 'NEW', 'NEW']);

    const balances = (await admin.query(
      `SELECT i.item_name, l.name AS location, sum(m.quantity_delta)::text AS qty, bool_and(m.movement_type = 'OPENING') AS opening
       FROM stock_movement m JOIN item_master i ON i.id = m.item_id JOIN stock_location l ON l.id = m.location_id
       WHERE i.branch_id = $1 GROUP BY 1, 2 ORDER BY 1`, [owner.branchId])).rows;
    expect(balances).toEqual([
      { item_name: 'Basmati Rice', location: 'Main Store', qty: '250.000000', opening: true },
      { item_name: 'Chicken', location: 'Main Freezer', qty: '40.500000', opening: true },
      { item_name: 'ہرا دھنیا', location: 'Upper Kitchen', qty: '12.000000', opening: true },
    ]);
    const freezer = (await admin.query(
      `SELECT p.name FROM stock_location f JOIN stock_location p ON p.id = f.parent_id WHERE f.branch_id = $1 AND f.name = 'Main Freezer'`, [owner.branchId])).rows;
    expect(freezer).toEqual([{ name: 'Main Store' }]);
    const supplier = (await admin.query('SELECT contact, type FROM supplier_master WHERE name = $1', [`Akbari ${t}`])).rows[0];
    expect(supplier).toEqual({ contact: '0300-0000001, Shop 12', type: 'CREDIT' });

    // The same audit rows as the screens write, with the Owner as actor.
    const auditAfter = await Promise.all(audits.map(table => count(table)));
    expect(auditAfter.map((n, i) => n - auditBefore[i]!)).toEqual([1, 2, 2, 3, 3, 3, 3]);
    expect(await count('inventory_audit', 'actor_id = $1 AND actor_role = $2', [owner.userId, 'OWNER'])).toBe(3);
    expect(await count('stock_movement_audit', 'actor_id = $1', [owner.userId])).toBe(3);
    const batches = (await admin.query(
      'SELECT kind, rows_total, rows_new, rows_skipped, actor_role FROM import_batch WHERE branch_id = $1 ORDER BY created_at', [owner.branchId])).rows;
    expect(batches.map(b => [b.kind, b.rows_total, b.rows_new, b.rows_skipped, b.actor_role])).toEqual([
      ['units', 2, 1, 1, 'OWNER'], ['brands', 3, 2, 1, 'OWNER'], ['suppliers', 2, 2, 0, 'OWNER'], ['locations', 3, 3, 0, 'OWNER'],
      ['items', 3, 3, 0, 'OWNER'], ['pack_variants', 3, 3, 0, 'OWNER'], ['opening_stock', 3, 3, 0, 'OWNER'],
    ]);

    // Importing the opening stock file again: every row already exists, nothing is overwritten.
    const againCsv = 'item,location,quantity\nBasmati Rice,Main Store,999\n';
    const again = await previewAs(owner, 'opening_stock', againCsv);
    expect(again.json().rows[0]).toMatchObject({ status: 'ALREADY_EXISTS' });
    // Committing it creates nothing and still records the batch.
    const skipped = await commitAs(owner, 'opening_stock', againCsv, again.json().checksum);
    expect(skipped.json()).toMatchObject({ rows_total: 1, rows_new: 0, rows_skipped: 1 });
    expect(await count('stock_movement_audit', 'actor_id = $1', [owner.userId])).toBe(3);
  });

  it.each([['Manager', 'MANAGER'], ['Store Keeper', 'STORE_KEEPER']])('refuses a %s (403) and writes nothing', async (_who, roleName) => {
    const before = await count('brand_master');
    // A Manager or Store Keeper given every grantable permission (even a stored data.import) still lacks it.
    const all: AuthContext = {
      userId: 'not-owner', role: roleName, branchId: 'branch-x',
      permissions: new Set(effectivePermissions(roleName, [...GRANTABLE_CODES, 'data.import'], [{ code: 'data.import', effect: 'GRANT' }])),
    };
    expect(all.permissions!.has('brand.manage')).toBe(true);
    expect(all.permissions!.has('data.import')).toBe(false);
    const preview = await previewAs(all, 'brands', `name\nNope ${tag()}\n`);
    expect(preview.statusCode).toBe(403);
    const commit = await commitAs(all, 'brands', `name\nNope ${tag()}\n`, 'a'.repeat(64));
    expect(commit.statusCode).toBe(403);
    expect(await count('brand_master')).toBe(before);
  });

  it('answers 409 IMPORT_PREVIEW_STALE when the relevant data changed after the preview, and imports after a new preview', async () => {
    const owner = ownerIn(`branch-stale-${tag()}`);
    const csv = 'name,location_type,parent\nStore A,STORE,\n';
    const preview = await previewAs(owner, 'locations', csv);
    // Someone adds a location on the screen in the meantime.
    current = owner;
    expect((await app.inject({ method: 'POST', url: '/api/inventory/locations', payload: { name: 'Other', location_type: 'KITCHEN' } })).statusCode).toBe(201);
    const stale = await commitAs(owner, 'locations', csv, preview.json().checksum);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('IMPORT_PREVIEW_STALE');
    expect(await count('stock_location', 'branch_id = $1', [owner.branchId])).toBe(1);
    // A change in another branch does not make this preview stale.
    const fresh = await previewAs(owner, 'locations', csv);
    current = ownerIn(`branch-elsewhere-${tag()}`);
    await app.inject({ method: 'POST', url: '/api/inventory/locations', payload: { name: 'Elsewhere', location_type: 'STORE' } });
    expect((await commitAs(owner, 'locations', csv, fresh.json().checksum)).statusCode).toBe(201);
  });

  it('refuses errors and unconfirmed possible duplicates (422); inactive references are errors (ADR-0016)', async () => {
    const t = tag();
    const owner = ownerIn(`branch-422-${t}`);
    await importFile(owner, 'brands', `name\nClosed ${t}\nOpen ${t}\n`, ['NEW', 'NEW']);
    await importFile(owner, 'items', 'item_name,primary_item_type,base_uom,brand\nGhee,RAW_MATERIAL,KG,x\n', ['NEW']);
    current = owner;
    const closed = (await admin.query('SELECT id FROM brand_master WHERE name = $1', [`Closed ${t}`])).rows[0].id;
    expect((await app.inject({ method: 'PATCH', url: `/api/inventory/brands/${closed}`, payload: { active: false } })).statusCode).toBe(200);

    const csv = `item,brand,pack_unit,conversion_factor\nGhee,Closed ${t},TIN,16\nGhee,Open ${t},TIN,16\n`;
    const preview = await previewAs(owner, 'pack_variants', csv);
    expect(preview.json().rows.map((r: { status: string }) => r.status)).toEqual(['ERROR', 'NEW']);
    expect(preview.json().rows[0].issues).toEqual([{ field: 'brand', message: `Brand "Closed ${t}" is inactive` }]);
    const refused = await commitAs(owner, 'pack_variants', csv, preview.json().checksum);
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: 'IMPORT_HAS_ERRORS', rows: [2] });
    expect(await count('pack_variant pv JOIN item_master i ON i.id = pv.item_id', 'i.branch_id = $1', [owner.branchId])).toBe(0);

    const possible = `name\nopen-${t}\n`;
    const p2 = await previewAs(owner, 'brands', possible);
    expect(p2.json().rows[0].status).toBe('POSSIBLE_DUPLICATE');
    expect((await commitAs(owner, 'brands', possible, p2.json().checksum)).json()).toMatchObject({ error: 'IMPORT_UNCONFIRMED_DUPLICATES', rows: [2] });
    expect((await commitAs(owner, 'brands', possible, p2.json().checksum, [2])).statusCode).toBe(201);
    expect(await count('brand_master', 'name = $1', [`open-${t}`])).toBe(1);
  });

  describe('all or nothing', () => {
    beforeAll(async () => {
      // Test-only failure injection in this test schema: the database refuses two brand names at insert time.
      await admin.query(`CREATE FUNCTION test_import_explode() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.name LIKE 'Clash %' THEN RAISE EXCEPTION 'clash' USING ERRCODE = 'unique_violation'; END IF;
          IF NEW.name LIKE 'Explode %' THEN RAISE EXCEPTION 'explode'; END IF;
          RETURN NEW;
        END $$`);
      await admin.query('CREATE TRIGGER test_import_explode BEFORE INSERT ON brand_master FOR EACH ROW EXECUTE FUNCTION test_import_explode()');
    });

    it.each([
      ['a refusal by the service (422 IMPORT_ROW_FAILED)', 'Clash', 422],
      ['an unexpected database error (500)', 'Explode', 500],
    ])('rolls back every row, audit row and the batch on %s', async (_what, word, status) => {
      const t = tag();
      const owner = ownerIn(`branch-rollback-${t}`);
      const csv = `name\nFirst ${t}\nSecond ${t}\n${word} ${t}\nFourth ${t}\n`;
      const preview = await previewAs(owner, 'brands', csv);
      expect(preview.json().summary.new).toBe(4);
      const before = await Promise.all(['brand_master', 'brand_audit', 'import_batch'].map(table => count(table)));
      const response = await commitAs(owner, 'brands', csv, preview.json().checksum);
      expect(response.statusCode).toBe(status);
      if (status === 422) expect(response.json()).toMatchObject({ error: 'IMPORT_ROW_FAILED', row: 4, reason: 'DUPLICATE_BRAND_NAME' });
      else expect(response.json()).toEqual({ error: 'INTERNAL_ERROR', message: 'Operation failed' });
      expect(await Promise.all(['brand_master', 'brand_audit', 'import_batch'].map(table => count(table)))).toEqual(before);
      expect(await count('brand_master', 'name LIKE $1', [`% ${t}`])).toBe(0);
    });
  });

  it('two commits of the same file at the same time insert it once (the second sees a stale preview)', async () => {
    const owner = ownerIn(`branch-race-${tag()}`);
    // Items have no unique name in the database, so only the import lock prevents a double insert.
    const csv = ['item_name,primary_item_type,base_uom,brand', ...Array.from({ length: 30 }, (_, i) => `Race Item ${i},RAW_MATERIAL,KG,x`)].join('\n');
    const preview = await previewAs(owner, 'items', csv);
    const checksum = preview.json().checksum;
    current = owner;
    const send = () => app.inject({ method: 'POST', url: '/api/admin/imports/commit', payload: { kind: 'items', file_name: 'items.csv', csv, checksum } });
    const responses = await Promise.all([send(), send(), send()]);
    expect(responses.map(r => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect(await count('item_master', 'branch_id = $1', [owner.branchId])).toBe(30);
    expect(await count('import_batch', 'branch_id = $1', [owner.branchId])).toBe(1);
  });

  it('two different files committed at the same time are serialised: the second sees the first and needs a new preview', async () => {
    const owner = ownerIn(`branch-pair-${tag()}`);
    const first = 'name,location_type,parent\nP1,STORE,\n';
    const second = 'name,location_type,parent\nP2,STORE,\n';
    const [a, b] = [await previewAs(owner, 'locations', first), await previewAs(owner, 'locations', second)];
    current = owner;
    const responses = await Promise.all([
      app.inject({ method: 'POST', url: '/api/admin/imports/commit', payload: { kind: 'locations', file_name: 'a.csv', csv: first, checksum: a.json().checksum } }),
      app.inject({ method: 'POST', url: '/api/admin/imports/commit', payload: { kind: 'locations', file_name: 'b.csv', csv: second, checksum: b.json().checksum } }),
    ]);
    // The second commit sees the first one's location, so its preview is stale; it never imports blindly.
    expect(responses.map(r => r.statusCode).sort()).toEqual([201, 409]);
    expect(await count('stock_location', 'branch_id = $1', [owner.branchId])).toBe(1);
  });

  it('import_batch is append-only, even for the table owner; the API role can only insert and read it', async () => {
    const owner = ownerIn(`branch-append-${tag()}`);
    await importFile(owner, 'locations', 'name,location_type,parent\nAppend Store,STORE,\n', ['NEW']);
    const id = (await admin.query('SELECT id FROM import_batch WHERE branch_id = $1', [owner.branchId])).rows[0].id;
    await expect(admin.query('UPDATE import_batch SET rows_new = 0 WHERE id = $1', [id])).rejects.toThrow(/immutable/);
    await expect(admin.query('DELETE FROM import_batch WHERE id = $1', [id])).rejects.toThrow(/immutable/);
    // Since POS-1 (202612120010) menu_price_history and menu_audit reference import_batch: a plain TRUNCATE is
    // refused by that foreign key before the trigger runs; with CASCADE the append-only triggers refuse it.
    await expect(admin.query('TRUNCATE import_batch')).rejects.toThrow(/immutable|referenced in a foreign key constraint/);
    await expect(admin.query('TRUNCATE import_batch CASCADE')).rejects.toThrow(/immutable|never deleted/);
    await expect(runtime.query('UPDATE import_batch SET rows_new = 0 WHERE id = $1', [id])).rejects.toThrow(/permission denied/);
    await expect(runtime.query('DELETE FROM import_batch WHERE id = $1', [id])).rejects.toThrow(/permission denied/);
    await expect(runtime.query(
      `INSERT INTO import_batch (id, branch_id, kind, file_name, file_sha256, rows_total, rows_new, rows_skipped, actor_user_id, actor_role, created_at)
       VALUES ($1, 'b', 'units', 'f', $2, 1, 1, 0, 'u', 'OWNER', now() - interval '1 day')`, [randomUUID(), 'a'.repeat(64)],
    )).rejects.toThrow(/permission denied/);
    expect(await count('import_batch', 'id = $1', [id])).toBe(1);
  });

  describe('availability: commits never wait holding a connection (IMPORT_BUSY)', () => {
    const LOCK_KEY = "hashtextextended('itp:data-import', 0)";
    /** Fails the test instead of hanging when the API stops answering. */
    function answerWithin<T>(ms: number, work: Promise<T>): Promise<T> {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms); });
      return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
    }
    const smallPool = (max: number) => new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max });
    const commitOn = (target: ReturnType<typeof appOn>, kind: string, csv: string, checksum: string) =>
      target.inject({ method: 'POST', url: '/api/admin/imports/commit', payload: { kind, file_name: `${kind}.csv`, csv, checksum } });

    it('an import on a one-connection pool finishes: its reads (findActiveByName) use the import transaction', async () => {
      const pool = smallPool(1);
      const small = appOn(pool);
      try {
        const t = tag();
        current = ownerIn(`branch-one-${t}`);
        const csv = `name,contact,type\nOne Conn ${t},,CASH\nTwo Conn ${t},,CREDIT\n`;
        const preview = await answerWithin(10_000, small.inject({ method: 'POST', url: '/api/admin/imports/preview', payload: { kind: 'suppliers', file_name: 'suppliers.csv', csv } }));
        expect(preview.statusCode, preview.body).toBe(200);
        const committed = await answerWithin(10_000, commitOn(small, 'suppliers', csv, preview.json().checksum));
        expect(committed.statusCode, committed.body).toBe(201);
        expect(await count('supplier_master', 'name = ANY($1)', [[`One Conn ${t}`, `Two Conn ${t}`]])).toBe(2);
      } finally {
        await small.close();
        await pool.end();
      }
    }, 30_000);

    it('while another import holds the lock, every commit gets 409 IMPORT_BUSY at once and the API keeps answering', async () => {
      const pool = smallPool(3);
      const small = appOn(pool);
      const holder = await admin.connect();
      try {
        const t = tag();
        const owner = ownerIn(`branch-busy-${t}`);
        current = owner;
        const csv = `name,unit_type\nBusy ${t},COUNT\n`;
        const preview = await previewAs(owner, 'units', csv);
        expect(preview.statusCode, preview.body).toBe(200);
        await holder.query(`SELECT pg_advisory_lock(${LOCK_KEY})`);
        current = owner;
        const commits = Array.from({ length: 8 }, () => commitOn(small, 'units', csv, preview.json().checksum));
        const list = small.inject({ method: 'GET', url: '/api/inventory/uoms' });
        const answers = await answerWithin(10_000, Promise.all(commits));
        for (const answer of answers) {
          expect(answer.statusCode, answer.body).toBe(409);
          expect(answer.json()).toMatchObject({ error: 'IMPORT_BUSY', message: 'Another import is running; try again in a moment' });
        }
        expect((await answerWithin(10_000, list)).statusCode).toBe(200);
        expect(await count('uom_master', 'name = $1', [`Busy ${t}`])).toBe(0);

        await holder.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`);
        const retried = await answerWithin(10_000, commitOn(small, 'units', csv, preview.json().checksum));
        expect(retried.statusCode, retried.body).toBe(201);
        expect(await count('uom_master', 'name = $1', [`Busy ${t}`])).toBe(1);
      } finally {
        await holder.query(`SELECT pg_advisory_unlock_all()`);
        holder.release();
        await small.close();
        await pool.end();
      }
    }, 30_000);

    it('more concurrent commits than pool connections all finish (no hang) and a normal request still answers', async () => {
      const pool = smallPool(3);
      const small = appOn(pool);
      try {
        const t = tag();
        const owner = ownerIn(`branch-race-${t}`);
        const files = Array.from({ length: 8 }, (_, i) => `name,contact,type\nRace ${t} ${i},,CASH\n`);
        const checksums: string[] = [];
        for (const csv of files) {
          const preview = await previewAs(owner, 'suppliers', csv);
          expect(preview.statusCode, preview.body).toBe(200);
          checksums.push(preview.json().checksum);
        }
        current = owner;
        const commits = files.map((csv, i) => commitOn(small, 'suppliers', csv, checksums[i]!));
        const list = small.inject({ method: 'GET', url: '/api/inventory/uoms' });
        const answers = await answerWithin(15_000, Promise.all(commits));
        expect((await answerWithin(10_000, list)).statusCode).toBe(200);

        const outcomes = answers.map(answer => answer.statusCode === 201 ? 'CREATED' : `${answer.statusCode} ${answer.json().error}`);
        for (const outcome of outcomes) expect(['CREATED', '409 IMPORT_BUSY', '409 IMPORT_PREVIEW_STALE']).toContain(outcome);
        const created = outcomes.filter(outcome => outcome === 'CREATED').length;
        expect(created).toBeGreaterThanOrEqual(1);
        // Exactly the committed files' suppliers exist; nothing was half-imported.
        expect(await count('supplier_master', 'name LIKE $1', [`Race ${t} %`])).toBe(created);
        expect(await count('import_batch', 'branch_id = $1', [owner.branchId])).toBe(created);
      } finally {
        await small.close();
        await pool.end();
      }
    }, 30_000);
  });
});

describe('migration 202612090004_data_import_batch down', () => {
  // `down N`: every newer migration (ADR-0018, ADR-0019 S1, S3, …; none has data here) is rolled back first.
  const DOWN_COUNT = String(readdirSync(resolve('migrations')).filter(f => f.endsWith('.sql')).sort()
    .filter(f => f >= '202612090004_data_import_batch.sql').length);
  const schema = `import_down_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const down = () => execFileAsync(process.execPath, [resolve('node_modules/node-pg-migrate/bin/node-pg-migrate.js'), 'down', DOWN_COUNT, '-m', 'migrations',
    '--no-single-transaction', '--schema', schema, '--migrations-schema', schema], { cwd: resolve('.'), env: { ...process.env, DATABASE_URL: connectionString } });
  const tableExists = async () => (await admin.query(`SELECT to_regclass('${schema}.import_batch') IS NOT NULL AS present`)).rows[0].present;
  beforeAll(async () => { await admin.query(`CREATE SCHEMA ${schema}`); await runAuthoritativeMigrate(connectionString, schema); });
  afterAll(async () => { await admin.end(); });

  it('removes the table while nothing was imported, and refuses once the import log has rows', async () => {
    await down();
    expect(await tableExists()).toBe(false);
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await tableExists()).toBe(true);
    await admin.query(
      `INSERT INTO import_batch (id, branch_id, kind, file_name, file_sha256, rows_total, rows_new, rows_skipped, actor_user_id, actor_role)
       VALUES ($1, 'b', 'units', 'units.csv', $2, 1, 1, 0, 'u', 'OWNER')`, [randomUUID(), 'a'.repeat(64)]);
    await expect(down()).rejects.toMatchObject({ stderr: expect.stringContaining('import_batch is not empty') });
    expect(await tableExists()).toBe(true);
    expect(Number((await admin.query('SELECT count(*) FROM import_batch')).rows[0].count)).toBe(1);
  });
});

describe('ADR-0017 D-02 demo data (fresh databases)', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const demoName = `itp_demo_${suffix}_test`;
  const guardName = `itp_guard_${suffix}`;
  const urlFor = (database: string) => { const url = new URL(connectionString); url.pathname = `/${database}`; return url.toString(); };
  const server = new Pool({ connectionString, max: 1 });
  let demo: Pool;

  beforeAll(async () => {
    await server.query(`CREATE DATABASE ${demoName}`);
    await server.query(`CREATE DATABASE ${guardName}`);
    await runAuthoritativeMigrate(urlFor(demoName), 'public');
    demo = new Pool({ connectionString: urlFor(demoName), max: 4 });
    await demo.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
       VALUES ($1, 'demo.owner', 'Demo Owner', 'OWNER', 'branch-main', $2, false),
              ($3, 'demo.manager', 'Demo Manager', 'MANAGER', 'branch-main', $2, false)`,
      [randomUUID(), await hashPassword('demo-password-1'), randomUUID()],
    );
  }, 60_000);
  afterAll(async () => {
    await demo?.end();
    // Only the two databases this test created a moment ago (random names) are removed.
    for (const name of [demoName, guardName]) {
      if (name.includes(suffix)) await server.query(`DROP DATABASE IF EXISTS ${name}`);
    }
    await server.end();
  });

  it('accepts only database names ending in _demo or _test', () => {
    for (const name of ['erp_demo', 'erp_test', 'itp_x_demo', 'a_test']) expect(() => assertDemoDatabaseName(name)).not.toThrow();
    for (const name of ['erp_local', 'erp_test_be', 'erp_demo_backup', 'ERP_TEST', 'demo', 'test', 'erp_test ', 'erp-test']) {
      expect(() => assertDemoDatabaseName(name)).toThrow(DemoLoadRefused);
    }
  });

  it('npm run demo:load refuses a database whose name does not end in _demo or _test, and changes nothing', async () => {
    const run = execFileAsync(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'scripts/demo-load.ts', '--owner', 'demo.owner'], {
      cwd: resolve('.'), env: { ...process.env, DATABASE_URL: urlFor(guardName) },
    });
    await expect(run).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining(`Refused: the database "${guardName}" does not end in _demo or _test`) });
    const guard = new Pool({ connectionString: urlFor(guardName), max: 1 });
    try {
      expect(Number((await guard.query(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`)).rows[0].count)).toBe(0);
    } finally {
      await guard.end();
    }
  });

  it('refuses a user who is not an active Owner', async () => {
    await expect(loadDemoData({ pool: demo, ownerUsername: 'demo.manager', dataDir: resolve('demo-data') })).rejects.toThrow(DemoLoadRefused);
    await expect(loadDemoData({ pool: demo, ownerUsername: 'nobody', dataDir: resolve('demo-data') })).rejects.toThrow(DemoLoadRefused);
    expect(Number((await demo.query('SELECT count(*) FROM import_batch')).rows[0].count)).toBe(0);
  });

  it('loads cleanly into a fresh _test database; a second load finds everything ALREADY_EXISTS', async () => {
    const lines: string[] = [];
    const first = await loadDemoData({ pool: demo, ownerUsername: 'demo.owner', dataDir: resolve('demo-data'), log: line => lines.push(line) });
    expect(first.map(r => r.kind)).toEqual(['units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants', 'opening_stock']);
    for (const result of first) expect(result.duplicate_in_file).toBe(0);
    const byKind = Object.fromEntries(first.map(r => [r.kind, r]));
    // Seeded units (KG, GRAM, LITER, ML, PCS) and "Generic / No Brand" already exist after the migrations.
    expect(byKind.units).toMatchObject({ rows_total: 13, new: 8, already_exists: 5 });
    expect(byKind.brands).toMatchObject({ rows_total: 15, new: 14, already_exists: 1 });
    for (const kind of ['suppliers', 'locations', 'items', 'pack_variants', 'opening_stock']) {
      expect(byKind[kind]!.new).toBe(byKind[kind]!.rows_total);
    }
    expect(byKind.items!.rows_total).toBeGreaterThanOrEqual(60);
    const counts = (await demo.query(`SELECT
      (SELECT count(*) FROM item_master)::int AS items, (SELECT count(*) FROM stock_location)::int AS locations,
      (SELECT count(*) FROM supplier_master)::int AS suppliers, (SELECT count(*) FROM pack_variant)::int AS packs,
      (SELECT count(*) FROM stock_movement WHERE movement_type = 'OPENING')::int AS openings,
      (SELECT count(*) FROM import_batch)::int AS batches,
      (SELECT count(DISTINCT actor_id) FROM inventory_audit)::int AS item_actors`)).rows[0];
    expect(counts).toEqual({
      items: byKind.items!.rows_total, locations: byKind.locations!.rows_total, suppliers: byKind.suppliers!.rows_total,
      packs: byKind.pack_variants!.rows_total, openings: byKind.opening_stock!.rows_total, batches: 7, item_actors: 1,
    });
    expect(lines[0]).toMatch(/as Owner "demo.owner"/);

    const second = await loadDemoData({ pool: demo, ownerUsername: 'demo.owner', dataDir: resolve('demo-data') });
    for (const result of second) {
      expect(result).toMatchObject({ new: 0, duplicate_in_file: 0, already_exists: result.rows_total });
      expect(result.batch_id).toBeUndefined();
    }
    expect(Number((await demo.query('SELECT count(*) FROM import_batch')).rows[0].count)).toBe(7);
  }, 120_000);

  it('after the clean load the guard passes: demo rows and the units / brand the migrations seed are allowed', async () => {
    // PACKET, BOX, BAG, TIN, CARTON, CRATE, BOTTLE are seeded by the migrations but not in demo-data/units.csv.
    expect(Number((await demo.query(`SELECT count(*) FROM uom_master WHERE name IN ('PACKET', 'BOX', 'BOTTLE')`)).rows[0].count)).toBe(3);
    await expect(assertOnlyDemoData(demo, demoName, resolve('demo-data'))).resolves.toBeUndefined();
  });

  describe('refuses any record the demo set did not create (each case in a rolled-back transaction)', () => {
    const KG = 'a0000000-0000-4000-8000-000000000001';
    const cases: { name: string; sql: string; params: () => unknown[]; message: string }[] = [
      { name: 'an item in the Owner\'s branch', sql: `INSERT INTO item_master (id, item_name, primary_item_type, base_uom_id, brand, branch_id) VALUES ($1, 'Real Chicken Karahi Mix', 'RAW_MATERIAL', $2, 'Generic / No Brand', 'branch-main')`,
        params: () => [randomUUID(), KG], message: 'item "Real Chicken Karahi Mix" (branch branch-main)' },
      { name: 'an item in another branch', sql: `INSERT INTO item_master (id, item_name, primary_item_type, base_uom_id, brand, branch_id) VALUES ($1, 'Other Branch Flour', 'RAW_MATERIAL', $2, 'Generic / No Brand', 'branch-other')`,
        params: () => [randomUUID(), KG], message: 'item "Other Branch Flour" (branch branch-other)' },
      { name: 'a location in another branch', sql: `INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-other', 'Other Branch Store', 'STORE')`,
        params: () => [randomUUID()], message: 'location "Other Branch Store" (branch branch-other)' },
      { name: 'a supplier', sql: `INSERT INTO supplier_master (id, name, type) VALUES ($1, 'Real Traders Pvt', 'CASH')`,
        params: () => [randomUUID()], message: 'supplier "Real Traders Pvt"' },
      { name: 'a unit that is neither demo nor seeded', sql: `INSERT INTO uom_master (id, name, unit_type) VALUES ($1, 'MAUND', 'WEIGHT')`,
        params: () => [randomUUID()], message: 'unit "MAUND"' },
      { name: 'a brand that is neither demo nor seeded', sql: `INSERT INTO brand_master (id, name) VALUES ($1, 'Real Brand Foods')`,
        params: () => [randomUUID()], message: 'brand "Real Brand Foods"' },
    ];
    for (const testCase of cases) {
      it(`${testCase.name}`, async () => {
        const client = await demo.connect();
        try {
          await client.query('BEGIN');
          await client.query(testCase.sql, testCase.params());
          const refused = assertOnlyDemoData(client, demoName, resolve('demo-data'));
          await expect(refused).rejects.toThrow(DemoLoadRefused);
          await expect(refused).rejects.toThrow(`already holds records that are not demo data (1: ${testCase.message})`);
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      });
    }
  });

  it('npm run demo:load path: refuses another branch\'s location and a supplier, and changes nothing', async () => {
    // Runs after the clean load: the database holds only demo data so far.
    await demo.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-other', 'Other Branch Store', 'STORE')`, [randomUUID()]);
    await demo.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, 'Real Traders Pvt', 'CASH')`, [randomUUID()]);
    const before = (await demo.query(`SELECT (SELECT count(*) FROM import_batch)::int AS batches, (SELECT count(*) FROM supplier_audit)::int AS audits`)).rows[0];
    const refused = loadDemoData({ pool: demo, ownerUsername: 'demo.owner', dataDir: resolve('demo-data') });
    await expect(refused).rejects.toThrow(DemoLoadRefused);
    await expect(refused).rejects.toThrow(/already holds records that are not demo data \(2: location "Other Branch Store" \(branch branch-other\), supplier "Real Traders Pvt"\)/);
    expect((await demo.query(`SELECT (SELECT count(*) FROM import_batch)::int AS batches, (SELECT count(*) FROM supplier_audit)::int AS audits`)).rows[0]).toEqual(before);
  }, 60_000);
});
