import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { insertOwnerOnOldSchema } from './helpers/old-schema-owner.js';
import {
  closeUnderRequirements, GRANTABLE_CODES, KITCHEN_STARTING_CODES, STORE_KEEPER_COUNT_CODES, STORE_KEEPER_DEMAND_CODES, STORE_KEEPER_STARTING_CODES,
} from '../../src/identity/domain/permissions.js';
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
import { PgStockCountRepository } from '../../src/inventory/persistence/pg-stock-count-repository.js';
import { HIDDEN_FROM_COUNTER } from '../../src/inventory/domain/stock-count-view.js';
import type { StockTransfer } from '../../src/inventory/domain/stock-transfer.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeNotificationRowsForDownTest } from './helpers/notification-rows.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const COUNT_MIGRATION = '202612090040_inventory_stock_count';
const MIGRATIONS = readdirSync(resolve('migrations')).filter(f => f.endsWith('.sql')).sort();
/** `up N`: everything before this slice (upgrade path from the S1 head). */
const BEFORE_S3 = String(MIGRATIONS.indexOf(`${COUNT_MIGRATION}.sql`));
const BRANCH = 'branch-main';
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;

type Who = 'owner' | 'manager' | 'keeper' | 'kitchen' | 'otherBranch' | 'sender' | 'receiver' | 'keeperFinaliser';

/** Every key at any depth of a JSON value. */
function keysDeep(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach(v => keysDeep(v, into));
  else if (value !== null && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) { into.add(key); keysDeep(v, into); }
  }
  return into;
}
const leaked = (body: unknown) => [...keysDeep(body)].filter(k => (HIDDEN_FROM_COUNTER as readonly string[]).includes(k));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('ADR-0019 S3: stock count (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `stock_count_${suffix}`;
  const role = `stock_count_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 24 });
  const items = new PgItemRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const transfers = new PgStockTransferRepository(runtime);
  const counts = new PgStockCountRepository(runtime);
  const contexts = {} as Record<Who, AuthContext>;
  const app = buildApp({
    repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
    packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
    stockRepository: stock, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: transfers,
    stockCountRepository: counts,
    // Test-only trusted provider: the context is picked by a header the test sets.
    authProvider: async request => contexts[request.headers['x-test-as'] as Who] ?? null,
  });
  const place = { upper: '', upperFreezer: '', kitchenStore: '' };
  let legacyItem = '';
  let legacyStore = '';

  const call = (who: Who, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { 'x-test-as': who }, ...(payload === undefined ? {} : { payload: payload as object }) });
  const newStore = async (type: 'STORE' | 'KITCHEN' = 'STORE') => (await locations.create({ name: uniq(type === 'STORE' ? 'Store' : 'Kitchen'), location_type: type }, contexts.owner)).id;
  const newItem = async (name = 'Rice') => (await items.create({ item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, contexts.owner)).id;
  const opening = (item: string, location: string, quantity: string) => stock.createOpening({ item_id: item, location_id: location, quantity }, contexts.owner);
  const send = (from: string, to: string, item: string, quantity: string) => transfers.send(
    { from_location_id: from, to_location_id: to, confirmNegative: true, lines: [{ item_id: item, quantity }] }, contexts.owner) as Promise<StockTransfer>;
  const balance = async (item: string, location: string) => (await admin.query<{ b: string }>(
    'SELECT COALESCE(sum(quantity_delta), 0)::text AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [item, location])).rows[0]!.b;
  const num = (value: string | null | undefined) => Number(value);
  const start = async (who: Who, location: string, itemIds?: string[]) => {
    const response = await call(who, 'POST', '/api/inventory/counts', { location_id: location, ...(itemIds ? { item_ids: itemIds } : {}) });
    expect(response.statusCode, response.body).toBe(201);
    return response.json();
  };
  const save = async (who: Who, countId: string, entries: { line_id: string; counted_quantity: string | null; note?: string | null }[]) => {
    const response = await call(who, 'PUT', `/api/inventory/counts/${countId}/entries`, { entries });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  const submit = async (who: Who, countId: string) => {
    const response = await call(who, 'POST', `/api/inventory/counts/${countId}/submit`, {});
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  const view = async (who: Who, countId: string) => (await call(who, 'GET', `/api/inventory/counts/${countId}`)).json();
  /**
   * Mahir 4.7 (PKQ-204): posting needs a reason on every line with a difference. These tests are about the count
   * itself, so every such line gets "Ginti ki ghalti" (seeded, both directions); the 4.7 rules have their own file.
   */
  let countErrorReason = '';
  const reasonLines = async (countId: string) => ((await view('manager', countId)).lines as { id: string; difference_quantity: string | null }[])
    .filter(l => l.difference_quantity !== null && Number(l.difference_quantity) !== 0).map(l => ({ line_id: l.id, reason_id: countErrorReason }));
  const withReasons = async (countId: string, body: { round: number; note?: string }) => {
    const reasons = await reasonLines(countId);
    return reasons.length > 0 ? { ...body, reasons } : body;
  };
  const giveReasons = async (countId: string) => {
    const response = await call('manager', 'PUT', `/api/inventory/counts/${countId}/reasons`, { lines: await reasonLines(countId) });
    expect(response.statusCode, response.body).toBe(200);
  };
  /** A one-item count at a fresh store: opening `book`, counted `counted`, submitted. */
  const submittedCount = async (book: string, counted: string) => {
    const store = await newStore();
    const item = await newItem();
    await opening(item, store, book);
    const count = await start('keeper', store, [item]);
    await save('keeper', count.id, [{ line_id: count.lines[0].id, counted_quantity: counted }]);
    await submit('keeper', count.id);
    return { store, item, count, lineId: count.lines[0].id as string };
  };

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    // Upgrade path: the S1 head with ledger history, then S3 (and S2 after it) on top.
    await runAuthoritativeMigrate(connectionString, schema, BEFORE_S3);
    // SQL, not createOwnerAccount: the identity repository targets the latest schema (POS-2's app_user.pos_department_id).
    const created = await insertOwnerOnOldSchema(admin, BRANCH, 'first-owner-password');
    contexts.owner = { userId: created.id, role: 'OWNER', branchId: BRANCH, permissions: new Set([...GRANTABLE_CODES, 'users.manage', 'data.import', 'location.deactivate', 'supplier.deactivate']) };
    const legacyOwner = contexts.owner;
    legacyStore = (await new PgStockLocationRepository(admin).create({ name: uniq('Legacy Store'), location_type: 'STORE' }, legacyOwner)).id;
    // SQL, not the item API: the API now writes the S2 approval column, and S2 (…0050) comes after S3.
    legacyItem = randomUUID();
    await admin.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand)
      SELECT $1, $2, $3, 'RAW_MATERIAL', id, 'Generic / No Brand' FROM uom_master WHERE lower(btrim(name)) = 'kg' AND active`, [legacyItem, BRANCH, uniq('Legacy Oil')]);
    // SQL as well: the repositories now write live data (202612110010, newer than this schema).
    await admin.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'OPENING', 20)`,
      [randomUUID(), legacyItem, legacyStore]);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    contexts.manager = { userId: randomUUID(), role: 'MANAGER', branchId: BRANCH, permissions: new Set(closeUnderRequirements(GRANTABLE_CODES)) };
    contexts.keeper = { userId: randomUUID(), role: 'STORE_KEEPER', branchId: BRANCH, permissions: new Set(STORE_KEEPER_COUNT_CODES) };
    contexts.otherBranch = { ...contexts.manager, userId: randomUUID(), branchId: 'branch-other' };
    place.upper = await newStore('KITCHEN');
    place.upperFreezer = (await locations.create({ name: uniq('Upper Freezer'), location_type: 'FREEZER', parent_id: place.upper }, contexts.owner)).id;
    place.kitchenStore = await newStore();
    contexts.kitchen = {
      userId: randomUUID(), role: 'KITCHEN', branchId: BRANCH, kitchenLocationId: place.upper,
      permissions: new Set([...KITCHEN_STARTING_CODES, 'count.view', 'count.enter']),
    };
    const reasons = (await call('manager', 'GET', '/api/inventory/counts/reasons')).json() as { id: string; name: string }[];
    countErrorReason = reasons.find(r => r.name === 'Ginti ki ghalti')!.id;
  });
  afterAll(async () => { await app.close(); await runtime.end(); await admin.end(); });

  it('upgrade: seeds the count codes (Manager all three; Store Keeper view + enter and what they require, with its S2 demand set; Kitchen view + enter since Mahir 4.7)', async () => {
    const rows = (await admin.query(`SELECT role, permission_code FROM role_permission
      WHERE permission_code LIKE 'count.%' OR (role = 'STORE_KEEPER') ORDER BY role, permission_code`)).rows;
    expect(rows).toEqual([
      // Mahir 4.7 (migration 202612310620, PKQ-206): Kitchen enters its closing count; count.finalise stays with Owner / Manager.
      { role: 'KITCHEN', permission_code: 'count.enter' }, { role: 'KITCHEN', permission_code: 'count.view' },
      { role: 'MANAGER', permission_code: 'count.enter' }, { role: 'MANAGER', permission_code: 'count.finalise' },
      { role: 'MANAGER', permission_code: 'count.view' },
      ...[...STORE_KEEPER_STARTING_CODES].sort().map(code => ({ role: 'STORE_KEEPER', permission_code: code })),
    ]);
  });

  it('upgrade: ledger rows written before S3 keep ledger_seq NULL; every new row gets a larger number than the last', async () => {
    const before = (await admin.query('SELECT ledger_seq FROM stock_movement WHERE item_id = $1', [legacyItem])).rows;
    expect(before).toEqual([{ ledger_seq: null }]);
    const store = await newStore();
    const item = await newItem();
    await opening(item, store, '5');
    await send(store, place.kitchenStore, item, '1');
    const seqs = (await admin.query(`SELECT ledger_seq::int AS s FROM stock_movement WHERE item_id = $1 ORDER BY ledger_seq`, [item])).rows.map(r => r.s);
    expect(seqs).toHaveLength(2);
    expect(seqs[0]).toBeGreaterThan(0);
    expect(seqs[1]).toBeGreaterThan(seqs[0]);
    // A count of the legacy pair works too: its book is the pre-S3 history (ledger_seq_at_count 0).
    const count = await start('keeper', legacyStore);
    await save('keeper', count.id, [{ line_id: count.lines[0].id, counted_quantity: '19' }]);
    const line = (await admin.query('SELECT book_at_count::text, ledger_seq_at_count FROM stock_count_line WHERE stock_count_id = $1', [count.id])).rows[0];
    expect(line).toEqual({ book_at_count: '20.000000', ledger_seq_at_count: '0' });
    await call('manager', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'Legacy check only' });
  });

  it('start ALL takes every active item with a stock record (zero and negative balances too); SELECTED only the chosen ones', async () => {
    const store = await newStore();
    const [rice, ghee, salt, sugar, inactive] = [await newItem('Rice'), await newItem('Ghee'), await newItem('Salt'), await newItem('Sugar'), await newItem('Old')];
    await opening(rice, store, '10');
    await opening(ghee, store, '1');
    await send(store, place.kitchenStore, ghee, '3');           // ghee is now -2
    await opening(salt, store, '2');
    await send(store, place.kitchenStore, salt, '2');           // salt is now 0
    await opening(inactive, store, '4');
    await admin.query('UPDATE item_master SET active = false WHERE id = $1', [inactive]);
    // sugar: no stock record here.
    const all = await start('keeper', store);
    expect(all).toMatchObject({ scope: 'ALL', status: 'COUNTING', round: 1, count_number: expect.stringMatching(/^CNT-\d{6,}$/) });
    expect(all.lines.map((l: { item_id: string }) => l.item_id).sort()).toEqual([rice, ghee, salt].sort());
    expect(all.lines.map((l: { line_no: number }) => l.line_no)).toEqual([1, 2, 3]);

    const again = await call('keeper', 'POST', '/api/inventory/counts', { location_id: store });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'COUNT_ALREADY_OPEN', count_id: all.id, count_number: all.count_number });

    const other = await newStore();
    await opening(rice, other, '1');
    const noRecord = await call('keeper', 'POST', '/api/inventory/counts', { location_id: other, item_ids: [rice, sugar] });
    expect(noRecord.statusCode).toBe(409);
    expect(noRecord.json()).toMatchObject({ error: 'NO_STOCK_RECORD', items: [{ item_id: sugar }] });
    expect(JSON.stringify(noRecord.json())).not.toMatch(/"(quantity|balance|book)/);
    const inactiveChosen = await call('keeper', 'POST', '/api/inventory/counts', { location_id: other, item_ids: [inactive] });
    expect(inactiveChosen.json().error).toBe('ITEM_INACTIVE');
    const selected = await start('keeper', other, [rice]);
    expect(selected).toMatchObject({ scope: 'SELECTED', lines: [{ item_id: rice, counted_quantity: null }] });

    const empty = await newStore();
    const none = await call('keeper', 'POST', '/api/inventory/counts', { location_id: empty });
    expect(none.statusCode).toBe(400);
    expect(none.json().error).toBe('NO_ITEMS_TO_COUNT');
    expect((await call('otherBranch', 'POST', '/api/inventory/counts', { location_id: empty })).statusCode).toBe(404);
    expect((await call('otherBranch', 'GET', `/api/inventory/counts/${all.id}`)).json().error).toBe('COUNT_NOT_FOUND');

    // Add an item later (COUNTING only); an item already on the count is refused.
    await opening(sugar, store, '3');
    const added = await call('keeper', 'POST', `/api/inventory/counts/${all.id}/lines`, { item_ids: [sugar] });
    expect(added.statusCode).toBe(200);
    expect(added.json().lines.at(-1)).toMatchObject({ item_id: sugar, line_no: 4 });
    expect((await call('keeper', 'POST', `/api/inventory/counts/${all.id}/lines`, { item_ids: [sugar] })).json().error).toBe('ITEM_ALREADY_IN_COUNT');
  });

  it('two starts for one location at the same moment: one count, the other 409 COUNT_ALREADY_OPEN', async () => {
    const store = await newStore();
    const item = await newItem();
    await opening(item, store, '1');
    const results = await Promise.all([1, 2, 3].map(() => call('keeper', 'POST', '/api/inventory/counts', { location_id: store })));
    expect(results.map(r => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect(results.filter(r => r.statusCode === 409).every(r => r.json().error === 'COUNT_ALREADY_OPEN')).toBe(true);
  });

  it('blind count: no response a counter can get contains a book value, in any status; the finaliser gets them', async () => {
    const store = await newStore();
    const [a, b] = [await newItem('Chicken'), await newItem('Onion')];
    await opening(a, store, '50');
    await opening(b, store, '8');
    const responses: { label: string; body: unknown }[] = [];
    const keep = (label: string, response: { statusCode: number; body: string; json: () => unknown }) => {
      responses.push({ label, body: response.json() });
      return response;
    };
    const started = keep('start', await call('keeper', 'POST', '/api/inventory/counts', { location_id: store, item_ids: [a] }));
    const count = started.json() as { id: string; lines: { id: string }[] };
    keep('pending', await call('keeper', 'GET', `/api/inventory/counts/pending-transfers?location_id=${store}`));
    keep('add', await call('keeper', 'POST', `/api/inventory/counts/${count.id}/lines`, { item_ids: [b] }));
    const lines = (await view('keeper', count.id)).lines as { id: string; item_id: string }[];
    keep('save', await call('keeper', 'PUT', `/api/inventory/counts/${count.id}/entries`,
      { entries: lines.map(l => ({ line_id: l.id, counted_quantity: l.item_id === a ? '48' : '8' })) }));
    keep('get-counting', await call('keeper', 'GET', `/api/inventory/counts/${count.id}`));
    keep('list', await call('keeper', 'GET', '/api/inventory/counts'));
    keep('submit', await call('keeper', 'POST', `/api/inventory/counts/${count.id}/submit`, {}));
    keep('get-submitted', await call('keeper', 'GET', `/api/inventory/counts/${count.id}`));
    const movements = await call('keeper', 'GET', `/api/inventory/counts/${count.id}/lines/${lines[0]!.id}/movements`);
    expect(movements.statusCode).toBe(403);
    keep('movements', movements);
    expect((await call('keeper', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 })).statusCode).toBe(403);
    expect((await call('keeper', 'POST', `/api/inventory/counts/${count.id}/send-back`, { reason: 'x', line_ids: [lines[0]!.id] })).statusCode).toBe(403);
    expect((await call('keeper', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'x' })).statusCode).toBe(403);
    // The finaliser sends one line back, the counter re-counts it, the finaliser finalises.
    const back = await call('manager', 'POST', `/api/inventory/counts/${count.id}/send-back`, { reason: 'Count the chicken again', line_ids: [lines[0]!.id] });
    expect(back.statusCode, back.body).toBe(200);
    keep('get-recount', await call('keeper', 'GET', `/api/inventory/counts/${count.id}`));
    keep('save-recount', await call('keeper', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: lines[0]!.id, counted_quantity: '47' }] }));
    keep('submit-recount', await call('keeper', 'POST', `/api/inventory/counts/${count.id}/submit`, {}));
    // Counter-facing errors carry no quantities either.
    keep('incomplete', await call('keeper', 'POST', `/api/inventory/counts/${count.id}/submit`, {}));
    const finalised = await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, await withReasons(count.id, { round: 2 }));
    expect(finalised.statusCode, finalised.body).toBe(200);
    keep('get-finalised', await call('keeper', 'GET', `/api/inventory/counts/${count.id}`));
    keep('list-finalised', await call('keeper', 'GET', `/api/inventory/counts?status=FINALISED`));
    for (const { label, body } of responses) expect({ label, leaked: leaked(body) }).toEqual({ label, leaked: [] });

    // The finaliser does receive them, also on a finalised count.
    const full = await view('manager', count.id);
    const chicken = full.lines.find((l: { item_id: string }) => l.item_id === a);
    expect(chicken).toMatchObject({ counted_quantity: '47.000000', book_at_count: '50.000000', difference_quantity: '-3.000000',
      result: { book_at_finalise: '50.000000', difference_quantity: '-3.000000', adjustment_movement_id: expect.any(String) } });
    // A counter who is also given stock.view still gets the counter view of a count (only count.finalise shows book values).
    contexts.keeper = { ...contexts.keeper, permissions: new Set([...STORE_KEEPER_COUNT_CODES, 'stock.view']) };
    try {
      expect(leaked(await view('keeper', count.id))).toEqual([]);
    } finally {
      contexts.keeper = { ...contexts.keeper, permissions: new Set(STORE_KEEPER_COUNT_CODES) };
    }
  });

  it('book_at_count, ledger_seq_at_count, counted_at and ledger_seq are written by the database only', async () => {
    const store = await newStore();
    const item = await newItem();
    await opening(item, store, '10');
    const count = await start('keeper', store);
    const lineId = count.lines[0].id as string;
    await expect(runtime.query('UPDATE stock_count_line SET book_at_count = 1 WHERE id = $1', [lineId])).rejects.toThrow(/permission denied/);
    await expect(runtime.query('UPDATE stock_count_line SET counted_at = now() WHERE id = $1', [lineId])).rejects.toThrow(/permission denied/);
    await expect(runtime.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, ledger_seq)
      VALUES ($1, $2, $3, 'ADJUSTMENT', 1, 'x', 1)`, [randomUUID(), item, store])).rejects.toThrow(/permission denied/);
    await expect(runtime.query('INSERT INTO stock_count_line (id, stock_count_id, line_no, item_id, book_at_count) VALUES ($1, $2, 9, $3, 5)',
      [randomUUID(), count.id, item])).rejects.toThrow(/permission denied/);
    await save('keeper', count.id, [{ line_id: lineId, counted_quantity: '9' }]);
    // Even the schema owner cannot plant values: the trigger overrides them.
    await admin.query('UPDATE stock_count_line SET book_at_count = 999, ledger_seq_at_count = 1 WHERE id = $1', [lineId]);
    expect((await admin.query('SELECT book_at_count::text AS b FROM stock_count_line WHERE id = $1', [lineId])).rows[0].b).toBe('10.000000');
    // Mahir 4.6 (contract 8): a free ADJUSTMENT row no longer commits (it must be the posting of a stock adjustment), so the
    // stamp is read inside the transaction, which is then rolled back; the stamping trigger is the same.
    const movementId = randomUUID();
    const planting = await admin.connect();
    try {
      await planting.query('BEGIN');
      await planting.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, ledger_seq)
        VALUES ($1, $2, $3, 'ADJUSTMENT', 1, 'Found one', 1)`, [movementId, item, store]);
      expect(Number((await planting.query('SELECT ledger_seq FROM stock_movement WHERE id = $1', [movementId])).rows[0].ledger_seq)).toBeGreaterThan(1);
      await expect(planting.query('COMMIT')).rejects.toThrow(/ADJUSTMENT_NOT_LINKED/);
    } finally {
      await planting.query('ROLLBACK');
      planting.release();
    }
  });

  it('worked example (design 5.3): counted 48, book 50, 10 sent later -> difference -2, ADJUSTMENT -2 "Stock count CNT-…", balance 38', async () => {
    const store = await newStore();
    const rice = await newItem('Rice Sella');
    await opening(rice, store, '50');
    const count = await start('keeper', store, [rice]);
    const lineId = count.lines[0].id as string;
    await save('keeper', count.id, [{ line_id: lineId, counted_quantity: '48' }]);
    const transfer = await send(store, place.kitchenStore, rice, '10');
    await submit('keeper', count.id);
    const review = (await view('manager', count.id)).lines[0];
    expect(review).toMatchObject({
      counted_quantity: '48.000000', book_at_count: '50.000000', book_now: '40.000000', moved_since_count: '-10.000000',
      movements_since_count: 1, difference_quantity: '-2.000000', balance_after_finalise: '38.000000', adjustment_blocked: false,
      incoming_transfers_pending: 0, result: null,
    });
    const moved = await call('manager', 'GET', `/api/inventory/counts/${count.id}/lines/${lineId}/movements`);
    expect(moved.json()).toEqual([expect.objectContaining({
      movement_type: 'TRANSFER_OUT', quantity_delta: '-10.000000', document_type: 'TRANSFER', document_number: transfer.transfer_number,
    })]);
    const done = await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, await withReasons(count.id, { round: 1, note: 'Checked' }));
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ status: 'FINALISED', finalised_by: contexts.manager.userId });
    expect(await balance(rice, store)).toBe('38.000000');
    const adjustment = (await admin.query(`SELECT quantity_delta::text AS q, reason FROM stock_movement
      WHERE item_id = $1 AND location_id = $2 AND movement_type = 'ADJUSTMENT'`, [rice, store])).rows;
    expect(adjustment).toEqual([{ q: '-2.000000', reason: `Stock count ${count.count_number}` }]);
    const results = (await admin.query(`SELECT r.counted_quantity::text AS c, r.book_at_count::text AS b, r.book_at_finalise::text AS f,
      r.difference_quantity::text AS d FROM stock_count_result r JOIN stock_count_line l ON l.id = r.stock_count_line_id WHERE l.stock_count_id = $1`, [count.id])).rows;
    expect(results).toEqual([{ c: '48.000000', b: '50.000000', f: '40.000000', d: '-2.000000' }]);
    const audit = (await admin.query(`SELECT action, actor_role FROM stock_count_audit WHERE stock_count_id = $1 ORDER BY occurred_at`, [count.id])).rows;
    // Mahir 4.7: the reasons sent with the finalise are saved (and audited) first, in the same transaction.
    expect(audit.map(r => r.action)).toEqual(['START', 'SAVE', 'SUBMIT', 'SET_REASONS', 'FINALISE']);
    expect(audit.slice(0, 3).every(r => r.actor_role === 'STORE_KEEPER')).toBe(true);
    const movementAudit = (await admin.query(`SELECT a.actor_role FROM stock_movement_audit a JOIN stock_movement m ON m.id = a.stock_movement_id
      WHERE m.reason = $1`, [`Stock count ${count.count_number}`])).rows;
    expect(movementAudit).toEqual([{ actor_role: 'MANAGER' }]);
    // Frozen afterwards.
    expect((await call('manager', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'late' })).json().error).toBe('COUNT_STATUS_CONFLICT');
    await expect(admin.query(`UPDATE stock_count SET status = 'CANCELLED', status_reason = 'x' WHERE id = $1`, [count.id])).rejects.toThrow(/final/);
  });

  it('a line with no difference gets a result and no adjustment; a negative balance is corrected to the counted quantity', async () => {
    const store = await newStore();
    const [same, minus] = [await newItem('Salt'), await newItem('Ghee')];
    await opening(same, store, '5');
    await opening(minus, store, '1');
    await send(store, place.kitchenStore, minus, '4');            // book -3
    const count = await start('keeper', store);
    await save('keeper', count.id, count.lines.map((l: { id: string; item_id: string }) => ({ line_id: l.id, counted_quantity: l.item_id === same ? '5' : '2' })));
    await submit('keeper', count.id);
    const done = await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, await withReasons(count.id, { round: 1 }));
    expect(done.statusCode, done.body).toBe(200);
    expect(await balance(same, store)).toBe('5.000000');
    expect(await balance(minus, store)).toBe('2.000000');
    const lines = done.json().lines as { item_id: string; result: { adjustment_movement_id: string | null; difference_quantity: string } }[];
    expect(lines.find(l => l.item_id === same)!.result).toMatchObject({ adjustment_movement_id: null, difference_quantity: '0.000000' });
    expect(lines.find(l => l.item_id === minus)!.result).toMatchObject({ difference_quantity: '5.000000' });
  });

  it('recount: lines are required and chosen by the finaliser; only they are emptied, the round goes up, earlier values stay in the audit', async () => {
    const store = await newStore();
    const [a, b] = [await newItem('Daal'), await newItem('Atta')];
    await opening(a, store, '10');
    await opening(b, store, '20');
    const count = await start('keeper', store);
    const lineA = count.lines.find((l: { item_id: string }) => l.item_id === a).id as string;
    const lineB = count.lines.find((l: { item_id: string }) => l.item_id === b).id as string;
    await save('keeper', count.id, [{ line_id: lineA, counted_quantity: '7' }, { line_id: lineB, counted_quantity: '20', note: 'Two bags' }]);
    await submit('keeper', count.id);
    for (const body of [{ reason: 'Again' }, { reason: 'Again', line_ids: [] }]) {
      const refused = await call('manager', 'POST', `/api/inventory/counts/${count.id}/send-back`, body);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error).toBe('RECOUNT_LINES_REQUIRED');
    }
    expect((await call('manager', 'POST', `/api/inventory/counts/${count.id}/send-back`, { reason: 'Again', line_ids: [randomUUID()] })).json().error)
      .toBe('UNKNOWN_COUNT_LINE');
    const back = await call('manager', 'POST', `/api/inventory/counts/${count.id}/send-back`, { reason: 'Please count the daal again', line_ids: [lineA] });
    expect(back.statusCode, back.body).toBe(200);
    const counter = await view('keeper', count.id);
    expect(counter).toMatchObject({ status: 'COUNTING', round: 2, recount_reason: 'Please count the daal again' });
    expect(counter.lines.find((l: { id: string }) => l.id === lineA)).toMatchObject({ counted_quantity: null, to_recount: true });
    expect(counter.lines.find((l: { id: string }) => l.id === lineB)).toMatchObject({ counted_quantity: '20.000000', note: 'Two bags', to_recount: false });
    const audit = (await admin.query(`SELECT before_data FROM stock_count_audit WHERE stock_count_id = $1 AND action = 'SEND_BACK'`, [count.id])).rows[0];
    expect(audit.before_data.lines.find((l: { id: string }) => l.id === lineA)).toMatchObject({ counted_quantity: '7.000000', book_at_count: '10.000000' });
    // Submit needs the emptied line again.
    const incomplete = await call('keeper', 'POST', `/api/inventory/counts/${count.id}/submit`, {});
    expect(incomplete.json()).toMatchObject({ error: 'COUNT_INCOMPLETE', line_ids: [lineA] });
    await save('keeper', count.id, [{ line_id: lineA, counted_quantity: '9' }]);
    await submit('keeper', count.id);
    const stale = await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'COUNT_CHANGED', round: 2 });
    expect((await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, await withReasons(count.id, { round: 2 }))).statusCode).toBe(200);
    expect(await balance(a, store)).toBe('9.000000');
  });

  it('COUNT_ADJUSTMENT_NEGATIVE (OQ-9): more sent after the count than was counted; a recount after the sends settles it', async () => {
    const { store, item, count, lineId } = await submittedCount('10', '5');
    await send(store, place.kitchenStore, item, '8');            // book now 2; 2 + (5 - 10) = -3
    const review = (await view('manager', count.id)).lines[0];
    expect(review).toMatchObject({ balance_after_finalise: '-3.000000', adjustment_blocked: true });
    const refused = await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'COUNT_ADJUSTMENT_NEGATIVE',
      lines: [{ line_id: lineId, book_now: '2.000000', difference_quantity: '-5.000000' }] });
    expect(await balance(item, store)).toBe('2.000000');
    expect((await admin.query(`SELECT count(*)::int AS n FROM stock_count_result r JOIN stock_count_line l ON l.id = r.stock_count_line_id
      WHERE l.stock_count_id = $1`, [count.id])).rows[0].n).toBe(0);
    await call('manager', 'POST', `/api/inventory/counts/${count.id}/send-back`, { reason: 'Count again after the sends', line_ids: [lineId] });
    await save('keeper', count.id, [{ line_id: lineId, counted_quantity: '0' }]);
    await submit('keeper', count.id);
    expect((await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, await withReasons(count.id, { round: 2 }))).statusCode).toBe(200);
    expect(await balance(item, store)).toBe('0.000000');
  });

  it('PENDING_TRANSFERS_TO_LOCATION (OQ-8): finalise is blocked while stock sent to the location waits to be received', async () => {
    const store = await newStore();
    const supplierStore = await newStore();
    const item = await newItem('Chicken');
    await opening(item, store, '10');
    await opening(item, supplierStore, '10');
    const transfer = await send(supplierStore, store, item, '4');
    const pending = await call('keeper', 'GET', `/api/inventory/counts/pending-transfers?location_id=${store}`);
    expect(pending.json()).toEqual([{ id: transfer.id, transfer_number: transfer.transfer_number, from_location_name: expect.any(String), created_at: expect.any(String) }]);
    const count = await start('keeper', store, [item]);
    await save('keeper', count.id, [{ line_id: count.lines[0].id, counted_quantity: '14' }]);
    await submit('keeper', count.id);
    expect((await view('manager', count.id)).lines[0].incoming_transfers_pending).toBe(1);
    const blocked = await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ error: 'PENDING_TRANSFERS_TO_LOCATION',
      lines: [{ line_id: count.lines[0].id, transfer_numbers: [transfer.transfer_number] }] });
    await transfers.receive(transfer.id, { lines: [{ line_id: transfer.lines[0]!.id, received_quantity: '4' }] }, contexts.owner);
    // Received after the item was counted: it shows as a movement since the count, and the counted 14 stands.
    const review = (await view('manager', count.id)).lines[0];
    expect(review).toMatchObject({ moved_since_count: '4.000000', difference_quantity: '4.000000', balance_after_finalise: '18.000000' });
    expect((await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, await withReasons(count.id, { round: 1 }))).statusCode).toBe(200);
    expect(await balance(item, store)).toBe('18.000000');
  });

  it('reserved reason: a manual adjustment cannot use "Stock count CNT-…" (API 400, and the database refuses it at commit)', async () => {
    const store = await newStore();
    const item = await newItem();
    await opening(item, store, '5');
    for (const reason of ['Stock count CNT-000001', '  stock count cnt-9 typed by hand']) {
      const response = await call('manager', 'POST', '/api/inventory/stock/adjustments', { item_id: item, location_id: store, quantity_delta: '1', reason });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('RESERVED_REASON');
    }
    await expect(runtime.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason)
      VALUES ($1, $2, $3, 'ADJUSTMENT', 1, 'Stock count CNT-000001')`, [randomUUID(), item, store])).rejects.toThrow(/must belong to a finalised stock count/);
    expect(await balance(item, store)).toBe('5.000000');
  });

  it('a location with an open count cannot be deactivated (API 409 and trigger)', async () => {
    const store = await newStore();
    const item = await newItem();
    await opening(item, store, '1');
    await stock.createAdjustment({ item_id: item, location_id: store, quantity_delta: '-1', reason: 'Used up' }, contexts.owner); // balance 0: only the count blocks it
    const count = await start('keeper', store);
    const response = await call('owner', 'PATCH', `/api/inventory/locations/${store}`, { active: false });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('LOCATION_HAS_OPEN_COUNT');
    await expect(admin.query('UPDATE stock_location SET active = false WHERE id = $1', [store])).rejects.toThrow(/open stock count/);
    await call('manager', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'Wrong location' });
    expect((await call('owner', 'PATCH', `/api/inventory/locations/${store}`, { active: false })).statusCode).toBe(200);
  });

  it('database backstops: lines frozen outside COUNTING, results only from finalise, no deletes, only allowed transitions', async () => {
    const { count, lineId } = await submittedCount('3', '3');
    await expect(admin.query('UPDATE stock_count_line SET counted_quantity = 1, counted_by = $2 WHERE id = $1', [lineId, 'x'])).rejects.toThrow(/COUNTING/);
    await expect(admin.query(`INSERT INTO stock_count_result (id, stock_count_line_id, counted_quantity, book_at_count, ledger_seq_at_count,
      book_at_finalise, difference_quantity) SELECT $1, id, counted_quantity, book_at_count, ledger_seq_at_count, 99, 0 FROM stock_count_line WHERE id = $2`,
    [randomUUID(), lineId])).rejects.toThrow(/Book at finalise/);
    await expect(admin.query('DELETE FROM stock_count_line WHERE id = $1', [lineId])).rejects.toThrow();
    await expect(admin.query('DELETE FROM stock_count WHERE id = $1', [count.id])).rejects.toThrow();
    await expect(admin.query(`UPDATE stock_count SET status = 'COUNTING' WHERE id = $1`, [count.id])).rejects.toThrow(/next round/);
    await expect(admin.query(`UPDATE stock_count SET status = 'FINALISED', finalised_at = now(), finalised_by = 'x' WHERE id = $1`, [count.id]))
      .rejects.toThrow(/needs a result/);
    await expect(admin.query(`UPDATE stock_count SET location_id = location_id, note = 'changed' WHERE id = $1`, [count.id])).rejects.toThrow(/immutable/);
    await expect(runtime.query('DELETE FROM stock_count_audit')).rejects.toThrow(/permission denied/);
    await expect(runtime.query('SELECT * FROM stock_count_audit')).rejects.toThrow(/permission denied/);
  });

  it('cut-off: a movement written at the same moment as a count save lands on exactly one side (ledger_seq decides)', async () => {
    for (let i = 0; i < 6; i += 1) {
      const store = await newStore();
      const item = await newItem();
      await opening(item, store, '30');
      const count = await start('keeper', store);
      const lineId = count.lines[0].id as string;
      // Hold the item + location lock so both writers queue behind it, then let them race.
      const holder = await admin.connect();
      try {
        await holder.query('BEGIN');
        await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))", [item, store]);
        const racing = i % 2 === 0
          ? [save('keeper', count.id, [{ line_id: lineId, counted_quantity: '25' }]), send(store, place.kitchenStore, item, '3')]
          : [send(store, place.kitchenStore, item, '3'), save('keeper', count.id, [{ line_id: lineId, counted_quantity: '25' }])];
        await sleep(150);
        await holder.query('COMMIT');
        await Promise.all(racing);
      } finally { holder.release(); }
      const line = (await admin.query(`SELECT book_at_count::text AS b, ledger_seq_at_count AS s FROM stock_count_line WHERE id = $1`, [lineId])).rows[0];
      const out = (await admin.query(`SELECT ledger_seq AS s FROM stock_movement WHERE item_id = $1 AND location_id = $2 AND movement_type = 'TRANSFER_OUT'`, [item, store])).rows[0];
      // Before the count: included in the book; after: not.
      expect(num(line.b)).toBe(BigInt(out.s) <= BigInt(line.s) ? 27 : 30);
      const review = (await view('manager', count.id)).lines[0];
      expect(num(review.book_at_count) + num(review.moved_since_count)).toBe(num(review.book_now));
      expect(review.book_now).toBe('27.000000');
    }
  });

  it('finalise racing a transfer send on the same item and location: same difference, consistent ledger', async () => {
    for (let i = 0; i < 4; i += 1) {
      const { store, item, count } = await submittedCount('40', '38');
      await giveReasons(count.id);
      const holder = await admin.connect();
      let results: PromiseSettledResult<unknown>[];
      try {
        await holder.query('BEGIN');
        await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))", [item, store]);
        const finalise = call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 });
        const transfer = send(store, place.kitchenStore, item, '5');
        await sleep(150);
        await holder.query('COMMIT');
        results = await Promise.allSettled([finalise, transfer]);
      } finally { holder.release(); }
      expect(results.map(r => r.status)).toEqual(['fulfilled', 'fulfilled']);
      expect((results[0] as PromiseFulfilledResult<{ statusCode: number }>).value.statusCode).toBe(200);
      const result = (await admin.query(`SELECT r.difference_quantity::text AS d, r.book_at_finalise::text AS f FROM stock_count_result r
        JOIN stock_count_line l ON l.id = r.stock_count_line_id WHERE l.stock_count_id = $1`, [count.id])).rows[0];
      expect(result.d).toBe('-2.000000');
      expect(['40.000000', '35.000000']).toContain(result.f);
      // Counted 38, minus the 5 sent after the count = 33, whichever ran first.
      expect(await balance(item, store)).toBe('33.000000');
    }
  });

  it('two finalisers at once: one finalises, the other gets COUNT_STATUS_CONFLICT; one adjustment; finalise vs cancel likewise', async () => {
    const { store, item, count } = await submittedCount('12', '10');
    await giveReasons(count.id);
    const both = await Promise.all([
      call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 }),
      call('owner', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 }),
    ]);
    expect(both.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(both.find(r => r.statusCode === 409)!.json().error).toBe('COUNT_STATUS_CONFLICT');
    expect((await admin.query(`SELECT count(*)::int AS n FROM stock_movement WHERE item_id = $1 AND location_id = $2 AND movement_type = 'ADJUSTMENT'`,
      [item, store])).rows[0].n).toBe(1);
    expect(await balance(item, store)).toBe('10.000000');

    const second = await submittedCount('12', '11');
    await giveReasons(second.count.id);
    const race = await Promise.all([
      call('manager', 'POST', `/api/inventory/counts/${second.count.id}/finalise`, { round: 1 }),
      call('owner', 'POST', `/api/inventory/counts/${second.count.id}/cancel`, { reason: 'Started by mistake' }),
    ]);
    expect(race.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const status = (await admin.query('SELECT status FROM stock_count WHERE id = $1', [second.count.id])).rows[0].status;
    expect(await balance(second.item, second.store)).toBe(status === 'FINALISED' ? '11.000000' : '12.000000');
  });

  it('count saves in parallel with transfers of several items do not deadlock (item-id order)', async () => {
    const store = await newStore();
    const itemIds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const item = await newItem(`Spice ${i}`);
      await opening(item, store, '100');
      itemIds.push(item);
    }
    const count = await start('keeper', store);
    const lines = count.lines as { id: string; item_id: string }[];
    const shuffled = (list: { id: string; item_id: string }[], seed: number) => [...list].sort((a, b) => ((a.id.charCodeAt(seed) + seed) % 7) - ((b.id.charCodeAt(seed) + seed) % 7));
    const work: Promise<unknown>[] = [];
    for (let round = 0; round < 6; round += 1) {
      work.push(call('keeper', 'PUT', `/api/inventory/counts/${count.id}/entries`,
        { entries: shuffled(lines, round).map((l, i) => ({ line_id: l.id, counted_quantity: String(90 + i + round) })) })
        .then(r => { expect(r.statusCode, r.body).toBe(200); }));
      work.push(transfers.send({ from_location_id: store, to_location_id: place.kitchenStore, confirmNegative: true,
        lines: [...itemIds].reverse().map(itemId => ({ item_id: itemId, quantity: '1' })) }, contexts.owner));
    }
    await Promise.all(work);
    const review = await view('manager', count.id);
    for (const line of review.lines) {
      expect(num(line.book_at_count) + num(line.moved_since_count)).toBe(num(line.book_now));
      expect(line.book_now).toBe('94.000000');
    }
  });

  it('Kitchen users (if granted count codes) see and start counts only in their kitchen set', async () => {
    const item = await newItem('Tomato');
    await opening(item, place.upperFreezer, '6');
    await opening(item, place.kitchenStore, '6');
    const own = await start('kitchen', place.upperFreezer);
    expect((await call('kitchen', 'POST', '/api/inventory/counts', { location_id: place.kitchenStore })).statusCode).toBe(404);
    const storeCount = await start('keeper', place.kitchenStore, [item]);
    expect((await call('kitchen', 'GET', `/api/inventory/counts/${storeCount.id}`)).json().error).toBe('COUNT_NOT_FOUND');
    expect((await call('kitchen', 'PUT', `/api/inventory/counts/${storeCount.id}/entries`,
      { entries: [{ line_id: storeCount.lines[0].id, counted_quantity: '1' }] })).statusCode).toBe(404);
    expect((await call('kitchen', 'GET', `/api/inventory/counts/pending-transfers?location_id=${place.kitchenStore}`)).statusCode).toBe(404);
    const listed = (await call('kitchen', 'GET', '/api/inventory/counts')).json() as { id: string; location_id: string }[];
    expect(listed.map(c => c.id)).toContain(own.id);
    expect(listed.every(c => [place.upper, place.upperFreezer].includes(c.location_id))).toBe(true);
    await save('kitchen', own.id, [{ line_id: own.lines[0].id, counted_quantity: '6' }]);
    const audit = (await admin.query(`SELECT DISTINCT actor_role FROM stock_count_audit WHERE stock_count_id = $1`, [own.id])).rows;
    expect(audit).toEqual([{ actor_role: 'KITCHEN' }]);
    // Fail closed: a Kitchen context without a link sees nothing.
    contexts.kitchen = { ...contexts.kitchen, kitchenLocationId: null };
    try {
      expect((await call('kitchen', 'GET', '/api/inventory/counts')).json()).toEqual([]);
      expect((await call('kitchen', 'GET', `/api/inventory/counts/${own.id}`)).statusCode).toBe(404);
    } finally { contexts.kitchen = { ...contexts.kitchen, kitchenLocationId: place.upper }; }
    await call('manager', 'POST', `/api/inventory/counts/${own.id}/cancel`, { reason: 'Test only' });
    await call('manager', 'POST', `/api/inventory/counts/${storeCount.id}/cancel`, { reason: 'Test only' });
  });

  it('blind-count probe: while an open count covers the item at the source, a sender without stock.view gets the minus warning for any quantity', async () => {
    // Store Keeper starting codes: transfer.send, no stock.view (QA S3 note).
    contexts.sender = { userId: randomUUID(), role: 'STORE_KEEPER', branchId: BRANCH, permissions: new Set(STORE_KEEPER_STARTING_CODES) };
    const store = await newStore();
    const to = await newStore();
    const [rice, salt] = [await newItem('Rice'), await newItem('Salt')];
    await opening(rice, store, '50');
    await opening(salt, store, '50');
    const sendAs = (who: Who, item: string, quantity: string, confirm = false) => call(who, 'POST', '/api/inventory/transfers',
      { from_location_id: store, to_location_id: to, ...(confirm ? { confirmNegative: true } : {}), lines: [{ item_id: item, quantity }] });
    // Without a count: only a quantity above the balance warns (ADR-0018 as before).
    const real = await sendAs('sender', rice, '60');
    expect([real.statusCode, real.json().error]).toEqual([409, 'STOCK_WILL_GO_NEGATIVE']);
    expect(JSON.stringify(real.json())).not.toMatch(/current_balance|balance_after/);
    expect((await sendAs('sender', rice, '1')).statusCode).toBe(201);

    const count = await start('keeper', store, [rice]);
    const probe = async () => {
      for (const quantity of ['0.5', '48', '49', '60']) {
        const response = await sendAs('sender', rice, quantity);
        expect({ quantity, status: response.statusCode, body: response.json() }).toEqual({ quantity, status: 409, body: real.json() });
      }
    };
    await probe();
    // Not on the count (SELECTED scope), or a caller with stock.view: unchanged.
    expect((await sendAs('sender', salt, '1')).statusCode).toBe(201);
    expect((await sendAs('manager', rice, '1')).statusCode).toBe(201);
    // Confirming works as today: sent; no minus confirmation is stored when the balance stays at or above zero.
    const confirmed = await sendAs('sender', rice, '1', true);
    expect(confirmed.statusCode, confirmed.body).toBe(201);
    const audit = (await admin.query(`SELECT after_data FROM stock_transfer_audit WHERE stock_transfer_id = $1`, [confirmed.json().id])).rows[0];
    expect(audit.after_data.negative_stock_confirmation ?? null).toBeNull();
    // SUBMITTED is still open.
    await save('keeper', count.id, [{ line_id: count.lines[0].id, counted_quantity: '40' }]);
    await submit('keeper', count.id);
    await probe();
    // Cancelled: back to normal. A count at another location changes nothing here.
    await call('manager', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'Test only' });
    await opening(rice, to, '1');
    const elsewhere = await start('keeper', to, [rice]);
    expect((await sendAs('sender', rice, '1')).statusCode).toBe(201);
    await call('manager', 'POST', `/api/inventory/counts/${elsewhere.id}/cancel`, { reason: 'Test only' });
  });

  it('blind-count probe on the excess part of a receive: the source side warns for any excess while a count covers it', async () => {
    // Receives more than was sent (transfer.receive_excess), no stock.view.
    contexts.receiver = { userId: randomUUID(), role: 'STORE_KEEPER', branchId: BRANCH,
      permissions: new Set(closeUnderRequirements(['item.view', 'location.view', 'transfer.view', 'transfer.receive', 'transfer.receive_excess'])) };
    const store = await newStore();
    const to = await newStore();
    const rice = await newItem('Rice');
    await opening(rice, store, '50');
    const sent = [await send(store, to, rice, '1'), await send(store, to, rice, '1'), await send(store, to, rice, '1')];
    const receive = (transfer: StockTransfer, quantity: string, confirm = false) => call('receiver', 'POST', `/api/inventory/transfers/${transfer.id}/receive`, {
      ...(confirm ? { confirmNegative: true } : {}),
      lines: [{ line_id: transfer.lines[0]!.id, received_quantity: quantity, ...(quantity === '1' ? {} : { variance_reason: 'Extra found in the box' }) }],
    });
    // A real minus warning for comparison (excess 60 > the 47 left at the source).
    const real = await receive(sent[0]!, '61');
    expect([real.statusCode, real.json().error]).toEqual([409, 'STOCK_WILL_GO_NEGATIVE']);
    expect(JSON.stringify(real.json())).not.toMatch(/current_balance|balance_after/);
    const count = await start('keeper', store, [rice]);
    for (const quantity of ['1.5', '2', '48']) {
      const response = await receive(sent[0]!, quantity);
      expect({ quantity, status: response.statusCode, body: response.json() }).toEqual({ quantity, status: 409, body: real.json() });
    }
    expect(await balance(rice, to)).toBe('0');
    // Confirming works as today; no excess (received as sent) asks nothing.
    const confirmed = await receive(sent[0]!, '2', true);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(await balance(rice, store)).toBe('46.000000');
    expect((await receive(sent[1]!, '1')).statusCode).toBe(200);
    await call('manager', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'Test only' });
    // Count closed: a small excess passes without a warning again.
    expect((await receive(sent[2]!, '2')).statusCode).toBe(200);
  });

  it('Q-046 covers count gains: a finaliser other than Owner / Manager gets 403 listing the approval-item gains at a kitchen; nothing written', async () => {
    contexts.keeperFinaliser = { userId: randomUUID(), role: 'STORE_KEEPER', branchId: BRANCH,
      permissions: new Set(closeUnderRequirements([...STORE_KEEPER_COUNT_CODES, 'stock.view', 'count.finalise'])) };
    const chicken = await newItem('Chicken');
    const mutton = await newItem('Mutton');
    const rice = await newItem('Rice');
    for (const item of [chicken, mutton]) await items.update(item, { needs_kitchen_approval: true }, contexts.owner);
    try {
      for (const item of [chicken, mutton, rice]) await opening(item, place.upperFreezer, '5');
      const count = await start('manager', place.upperFreezer, [chicken, mutton, rice]);
      const lineOf = (item: string) => count.lines.find((l: { item_id: string }) => l.item_id === item).id as string;
      // Chicken gains (approval), mutton loses (approval), rice gains (normal item).
      await save('manager', count.id, [{ line_id: lineOf(chicken), counted_quantity: '7' }, { line_id: lineOf(mutton), counted_quantity: '4' },
        { line_id: lineOf(rice), counted_quantity: '6' }]);
      await submit('manager', count.id);
      const movements = Number((await admin.query('SELECT count(*) FROM stock_movement')).rows[0].count);
      const refused = await call('keeperFinaliser', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1 });
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({
        error: 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY',
        lines: [{ line_id: lineOf(chicken), item_id: chicken, item_name: expect.stringContaining('Chicken') }],
      });
      expect(refused.json().lines).toHaveLength(1);
      expect(refused.json().message).toMatch(/^Only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer: Chicken/);
      expect(Number((await admin.query('SELECT count(*) FROM stock_movement')).rows[0].count)).toBe(movements);
      expect((await view('manager', count.id)).status).toBe('SUBMITTED');
      // Owner / Manager finalise as today.
      const done = await call('manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, await withReasons(count.id, { round: 1 }));
      expect(done.statusCode, done.body).toBe(200);
      expect([await balance(chicken, place.upperFreezer), await balance(mutton, place.upperFreezer), await balance(rice, place.upperFreezer)])
        .toEqual(['7.000000', '4.000000', '6.000000']);
      // Losses of an approval item stay open to that finaliser.
      const loss = await start('manager', place.upperFreezer, [chicken]);
      await save('manager', loss.id, [{ line_id: loss.lines[0].id, counted_quantity: '6' }]);
      await submit('manager', loss.id);
      const lossDone = await call('keeperFinaliser', 'POST', `/api/inventory/counts/${loss.id}/finalise`, await withReasons(loss.id, { round: 1 }));
      expect(lossDone.statusCode, lossDone.body).toBe(200);
      expect(await balance(chicken, place.upperFreezer)).toBe('6.000000');
    } finally {
      // The S2 Down (last test) refuses while an item needs approval.
      for (const item of [chicken, mutton]) await items.update(item, { needs_kitchen_approval: false }, contexts.owner);
    }
  });

  it('migration Down refuses while stock counts exist and changes nothing', async () => {
    // Later migrations (S2 …0050, perf indexes …0060; no data of their own here) roll back first.
    // P1a (newer) holds outbox events written by the producer hooks here; remove them so its Down passes and this one is tested
    // (the helper also takes back the Mahir 4.6 and 4.7 history, whose Downs refuse while it exists).
    await removeNotificationRowsForDownTest(admin);
    await runAuthoritativeMigrateDownTo(connectionString, schema, COUNT_MIGRATION);
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/stock counts exist/);
    expect(Number((await admin.query('SELECT count(*) FROM pgmigrations WHERE name = $1', [COUNT_MIGRATION])).rows[0].count)).toBe(1);
    // Mahir 4.7's Down keeps the two KITCHEN rows count.view / count.enter (valid codes an Owner could grant before 4.7).
    expect(Number((await admin.query(`SELECT count(*) FROM role_permission WHERE permission_code LIKE 'count.%'`)).rows[0].count)).toBe(7);
  }, 120_000);
});

describe('ADR-0019 S3 migration Down on other data (real PostgreSQL)', () => {
  const pools: Pool[] = [];
  async function freshSchema() {
    const schema = `stock_count_down_${randomUUID().replaceAll('-', '')}`;
    const bootstrap = new Pool({ connectionString });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    await bootstrap.end();
    // Every migration, then the later S2 (…0050, no data here) rolls back, so Down targets S3 (Down order: S2, then S3).
    await runAuthoritativeMigrate(connectionString!, schema);
    await runAuthoritativeMigrateDownTo(connectionString!, schema, COUNT_MIGRATION);
    const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
    pools.push(pool);
    return { schema, pool };
  }
  afterAll(async () => { await Promise.all(pools.map(pool => pool.end())); });

  it('refuses while a per-user override of a count code exists', async () => {
    const { schema, pool } = await freshSchema();
    const owner = await insertOwnerOnOldSchema(pool, BRANCH, 'first-owner-password');
    const hash = (await pool.query('SELECT password_hash FROM app_user WHERE id = $1', [owner.id])).rows[0].password_hash;
    const keeper = randomUUID();
    await pool.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'k.one', 'K', 'STORE_KEEPER', $2, $3)`, [keeper, BRANCH, hash]);
    await pool.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'count.enter', 'DENY', $2)`, [keeper, owner.id]);
    await expect(runAuthoritativeMigrateDown(connectionString!, schema)).rejects.toThrow(/overrides of count permissions/);
  }, 120_000);

  // Steps every later migration down and up again, one CLI call each: longer than the 15 s default as migrations are added (Mahir 10.1).
  it('without counts, Down removes the count objects, the count codes and ledger_seq; Up applies again', async () => {
    const { schema, pool } = await freshSchema();
    await runAuthoritativeMigrateDown(connectionString!, schema);
    const present = (await pool.query(`SELECT to_regclass('stock_count') AS t, to_regclass('stock_movement_ledger_seq') AS s,
      (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'ledger_seq') AS c`, [schema])).rows[0];
    expect(present).toEqual({ t: null, s: null, c: 0 });
    expect(Number((await pool.query(`SELECT count(*) FROM role_permission WHERE permission_code LIKE 'count.%'`)).rows[0].count)).toBe(0);
    // Store Keeper keeps item.view / location.view (valid codes an Owner may also have chosen) and the codes the
    // S2 Down keeps (its demand set without the requisition.* codes).
    expect((await pool.query(`SELECT permission_code FROM role_permission WHERE role = 'STORE_KEEPER' ORDER BY 1`)).rows.map(r => r.permission_code))
      .toEqual([...STORE_KEEPER_DEMAND_CODES].filter(code => !code.startsWith('requisition.')).sort());
    await runAuthoritativeMigrate(connectionString!, schema);
    expect((await pool.query(`SELECT to_regclass('stock_count') IS NOT NULL AS ok`)).rows[0].ok).toBe(true);
  }, 120_000);
});
