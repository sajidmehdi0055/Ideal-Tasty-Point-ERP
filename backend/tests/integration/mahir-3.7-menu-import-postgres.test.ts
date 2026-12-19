import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCsvTable } from '../../src/data-import/domain/csv.js';
import { MENU_EXPORT_COLUMNS, type MenuExportPart } from '../../src/pos/domain/menu-export.js';
import { csvFile, text } from '../../src/platform/text/csv.js';
import { createHarness } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 3.7 import on real PostgreSQL (docs/engineering/mahir-3.7-menu-export-import-contract.md I-0, I-1):
 * the round trip (export, edit in the file, import back) through the real routes, login and the shipped
 * runtime-grants.sql; one menu version per import; price history source IMPORT with the batch id; SIZE and IMPORT audit
 * rows with the batch id; the import_batch row of the new kinds; a stale preview; branch isolation; and migration
 * 202612310270 (Up / Down, Down refused while a menu import exists).
 */
const MIGRATION = '202612310270_menu_import_kinds';
const h = createHarness('mahir37i');
let m: Awaited<ReturnType<typeof h.menuFixtures>>;

const download = async (part: MenuExportPart) => (await h.ok('Owner', 'GET', `/api/pos/menu/export.csv?part=${part}`)).body;
/** A downloaded file as rows (column -> cell), and back to a file with the export's own writer. */
const rowsOf = (csv: string, part: MenuExportPart) =>
  readCsvTable(csv, MENU_EXPORT_COLUMNS[part].map(name => ({ name, required: false }))).rows.map(row => row.values);
const fileOf = (rows: Record<string, string>[], part: MenuExportPart) =>
  csvFile(MENU_EXPORT_COLUMNS[part], rows.map(row => MENU_EXPORT_COLUMNS[part].map(column => text(row[column] ?? ''))));

const previewAs = async (who: string, kind: string, csv: string) =>
  h.call(who, 'POST', '/api/admin/imports/preview', { kind, file_name: `menu-${kind}.csv`, csv });
const importFile = async (kind: string, csv: string) => {
  const preview = (await h.ok('Owner', 'POST', '/api/admin/imports/preview', { kind, file_name: `menu-${kind}.csv`, csv }, 200)).json();
  const commit = await h.call('Owner', 'POST', '/api/admin/imports/commit', { kind, file_name: `menu-${kind}.csv`, csv, checksum: preview.checksum });
  return { preview, commit };
};

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('OtherOwner', 'OWNER', { branch: 'branch-other' });
  m = await h.menuFixtures();
  for (const [id, code] of [[m.pizza.id, 'PZ1'], [m.pepsi.id, 'P2'], [m.sevenUp.id, 'P3'], [m.mango.id, 'P4'], [m.deal.id, 'DL1']] as const) {
    await h.ok('Owner', 'PATCH', `/api/pos/menu/items/${id}`, { code });
  }
}, 60_000);
afterAll(async () => { await h.tearDown(); });

describe('round trip: export, edit, import (I-1)', () => {
  it('the unedited export reads back with every row UNCHANGED (items as menu_sizes, add-ons as menu_prices)', async () => {
    const sizes = (await h.ok('Owner', 'POST', '/api/admin/imports/preview', { kind: 'menu_sizes', file_name: 'menu-items.csv', csv: await download('items') }, 200)).json();
    expect(sizes.summary).toMatchObject({ total: 6, update: 0, unchanged: 6, error: 0 });
    const prices = (await h.ok('Owner', 'POST', '/api/admin/imports/preview', { kind: 'menu_prices', file_name: 'menu-addons.csv', csv: await download('addons') }, 200)).json();
    expect(prices.summary).toMatchObject({ total: 1, unchanged: 1, error: 0 });
  });

  it('edited sizes and prices: one menu version, history source IMPORT, audit rows with the batch id; the new file reads back unchanged', async () => {
    const rows = rowsOf(await download('items'), 'items');
    const edit = (code: string, sizeName: string, change: Record<string, string>) => {
      Object.assign(rows.find(r => r.code === code && r.size === sizeName)!, change);
    };
    edit('PZ1', 'Medium', { price: '1250', size_name_ur: 'درمیانہ' });
    edit('PZ1', 'Large', { size_active: 'false' });
    edit('DL1', 'Regular', { price: '2100.00' });
    const csv = fileOf(rows, 'items');
    const versionBefore = Number(await h.menuVersion());
    const { preview, commit } = await importFile('menu_sizes', csv);
    expect(preview.summary).toMatchObject({ total: 6, update: 3, unchanged: 3, error: 0 });
    expect(commit.statusCode).toBe(201);
    const batch = commit.json();
    expect(batch).toMatchObject({ kind: 'menu_sizes', rows_total: 6, rows_new: 3, rows_skipped: 3 });
    expect(Number(await h.menuVersion())).toBe(versionBefore + 1);

    const history = (await h.admin.query(`SELECT menu_item_size_id, old_price::text, new_price::text, source FROM menu_price_history
      WHERE import_batch_id = $1 ORDER BY new_price`, [batch.id])).rows;
    expect(history).toEqual([
      { menu_item_size_id: m.pizza.medium, old_price: '1200.00', new_price: '1250.00', source: 'IMPORT' },
      { menu_item_size_id: m.deal.size, old_price: '2000.00', new_price: '2100.00', source: 'IMPORT' },
    ]);
    const audit = (await h.admin.query(`SELECT entity_type, entity_id, action, menu_version::text AS v FROM menu_audit WHERE import_batch_id = $1
      ORDER BY entity_type, entity_id`, [batch.id])).rows;
    const version = String(versionBefore + 1);
    expect(audit).toEqual([
      { entity_type: 'IMPORT', entity_id: null, action: 'IMPORT', v: version },
      { entity_type: 'PRICES', entity_id: null, action: 'PRICE_CHANGE', v: version },
      ...[m.pizza.medium, m.pizza.large].sort().map(id => ({ entity_type: 'SIZE', entity_id: id, action: 'UPDATE', v: version })),
    ]);
    const after = rowsOf(await download('items'), 'items');
    expect(after.find(r => r.code === 'PZ1' && r.size === 'Medium')).toMatchObject({ price: '1250.00', size_name_ur: 'درمیانہ' });
    expect(after.find(r => r.code === 'PZ1' && r.size === 'Large')).toMatchObject({ size_active: 'false' });
    const again = (await h.ok('Owner', 'POST', '/api/admin/imports/preview', { kind: 'menu_sizes', file_name: 'x.csv', csv }, 200)).json();
    expect(again.summary).toMatchObject({ update: 0, unchanged: 6 });
  });

  it('add-on prices through menu_prices', async () => {
    const rows = rowsOf(await download('addons'), 'addons');
    rows[0]!.price = '175';
    const { commit } = await importFile('menu_prices', fileOf(rows, 'addons'));
    expect(commit.statusCode).toBe(201);
    expect((await h.admin.query('SELECT menu_addon_id, new_price::text, source FROM menu_price_history WHERE import_batch_id = $1', [commit.json().id])).rows)
      .toEqual([{ menu_addon_id: m.cheese, new_price: '175.00', source: 'IMPORT' }]);
  });
});

describe('refusals', () => {
  it('a preview made stale by a screen change is 409; nothing was written', async () => {
    const csv = 'code,size,price\nP2,Regular,110\n';
    const preview = (await h.ok('Owner', 'POST', '/api/admin/imports/preview', { kind: 'menu_prices', file_name: 'p.csv', csv }, 200)).json();
    await h.ok('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: m.pepsi.size, price: '105', expected_price: '100' }] });
    const batches = await h.count('SELECT count(*) AS n FROM import_batch');
    const commit = await h.call('Owner', 'POST', '/api/admin/imports/commit', { kind: 'menu_prices', file_name: 'p.csv', csv, checksum: preview.checksum });
    expect([commit.statusCode, commit.json().error]).toEqual([409, 'IMPORT_PREVIEW_STALE']);
    expect(await h.count('SELECT count(*) AS n FROM import_batch')).toBe(batches);
  });

  it('switching off the last active size of an active item is an ERROR row; a Manager (no data.import) gets 403', async () => {
    const preview = (await previewAs('Owner', 'menu_sizes', 'code,size,size_active\nP2,Regular,false\n')).json();
    expect(preview.rows[0]).toMatchObject({ status: 'ERROR', issues: [{ field: 'size_active', message: 'An active item needs at least one active size' }] });
    expect((await previewAs('Manager', 'menu_sizes', 'code,size\nP2,Regular\n')).statusCode).toBe(403);
  });

  it("another branch's owner cannot reach this branch's items", async () => {
    const preview = (await previewAs('OtherOwner', 'menu_prices', 'code,size,price\nPZ1,Medium,1\n')).json();
    expect(preview.rows[0]).toMatchObject({ status: 'ERROR', issues: [{ field: 'code', message: 'Unknown item code "PZ1"' }] });
  });
});

describe(`migration ${MIGRATION}`, () => {
  it('widens import_batch_kind_check; Down refuses while a menu import exists, else restores the 5.2 list; Up again', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir37down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const kinds = async () => (await admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint
      WHERE conname = 'import_batch_kind_check' AND conrelid = 'import_batch'::regclass`)).rows[0].d as string;
    const raw = async (sql: string, params: unknown[] = []) => {
      const client = await admin.connect();
      try {
        await client.query('SET session_replication_role = replica');
        await client.query(sql, params);
      } finally {
        await client.query('SET session_replication_role = origin');
        client.release();
      }
    };
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
      const full = await kinds();
      expect(full).toContain(`'batch_recipes'::text, 'menu_sizes'::text, 'menu_prices'::text`);
      const id = randomUUID();
      await admin.query(`INSERT INTO import_batch (id, branch_id, kind, file_name, file_sha256, rows_total, rows_new, rows_skipped, actor_user_id, actor_role)
        VALUES ($1, 'b1', 'menu_prices', 'p.csv', $2, 1, 1, 0, 'u1', 'OWNER')`, [id, 'a'.repeat(64)]);
      const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
      expect(error).toMatch(/Rollback of slice 3\.7 refused/);
      expect(await kinds()).toBe(full);
      await raw('DELETE FROM import_batch WHERE id = $1', [id]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await kinds()).toBe(full.replace(`, 'menu_sizes'::text, 'menu_prices'::text`, ''));
      await runAuthoritativeMigrate(connectionString, schema);
      expect(await kinds()).toBe(full);
    } finally {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 180_000);
});
