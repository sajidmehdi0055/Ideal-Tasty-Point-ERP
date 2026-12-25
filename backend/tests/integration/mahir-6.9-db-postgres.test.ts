import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir slice 6.9, the database (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 3): the table rules, the
 * runtime role's grants, re-run, Down and its two refusals, Up again.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const NAME = '202612310680_inventory_kitchen_levels';
const KG = 'a0000000-0000-4000-8000-000000000001';

describe('kitchen levels: table, grants, Down (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `mahir69db_${suffix}`;
  const role = `mahir69db_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 2 });
  const id = { item: randomUUID(), other: randomUUID(), store: randomUUID(), storeFreezer: randomUUID(), kitchen: randomUUID(), kitchen2: randomUUID(), freezer: randomUUID(), far: randomUUID() };
  const own = (sql: string, params: unknown[] = []) => admin.query(sql, params);
  const app = (sql: string, params: unknown[] = []) => runtime.query(sql, params);
  const add = (location: string, levels: (number | null)[], item = id.item, branch = 'branch-main') => app(
    'INSERT INTO item_kitchen_level (item_id, location_id, branch_id, alert_qty, reorder_qty, max_qty) VALUES ($1, $2, $3, $4, $5, $6)',
    [item, location, branch, ...levels]);
  const exists = async () => (await own(`SELECT to_regclass('item_kitchen_level') IS NOT NULL AS t, to_regprocedure('inventory_guard_item_kitchen_level()') IS NOT NULL AS f`)).rows[0];

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    // The grants name the columns of the newest migration: applied after a full migrate, then back to this slice.
    await runAuthoritativeMigrate(connectionString, schema);
    await own(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await runAuthoritativeMigrateDownTo(connectionString, schema, NAME);
    for (const [item, branch] of [[id.item, 'branch-main'], [id.other, 'branch-b']]) {
      await own(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, $2, 'Cheese', 'RAW_MATERIAL', $3, 'G')`, [item, branch, KG]);
    }
    for (const [key, type, parent, branch] of [['store', 'STORE', null, 'branch-main'], ['storeFreezer', 'FREEZER', 'store', 'branch-main'],
      ['kitchen', 'KITCHEN', null, 'branch-main'], ['kitchen2', 'KITCHEN', null, 'branch-main'], ['freezer', 'FREEZER', 'kitchen', 'branch-main'],
      ['far', 'KITCHEN', null, 'branch-b']] as const) {
      await own('INSERT INTO stock_location (id, branch_id, name, location_type, parent_id) VALUES ($1, $2, $3, $4, $5)', [id[key], branch, key, type, parent && id[parent]]);
    }
  }, 180_000);
  afterAll(async () => {
    await runtime.end();
    await own(`DROP SCHEMA ${schema} CASCADE`);
    await own(`DROP OWNED BY ${role}`);
    await own(`DROP ROLE ${role}`);
    await admin.end();
  });

  it('only a kitchen of the item\'s branch; levels not negative; max not below reorder or alert', async () => {
    for (const place of [id.store, id.storeFreezer, id.freezer]) await expect(add(place, [1, 2, 3])).rejects.toThrow(/KITCHEN_LEVEL_LOCATION_INVALID/);
    await expect(add(id.far, [1, 2, 3])).rejects.toThrow(/item_kitchen_level_location_same_branch/);
    await expect(add(id.kitchen, [1, 2, 3], id.other)).rejects.toThrow(/item_kitchen_level_item_same_branch/);
    await expect(add(id.kitchen, [5, null, 4])).rejects.toThrow(/item_kitchen_level_order/);
    await expect(add(id.kitchen, [null, 5, 4])).rejects.toThrow(/item_kitchen_level_order/);
    for (const levels of [[-1, null, null], [null, -1, null], [null, null, -1]]) await expect(add(id.kitchen, levels)).rejects.toThrow(/check constraint/);
    await add(id.kitchen, [2, 3, 3]);
    await add(id.kitchen2, [null, null, null]);
    await expect(add(id.kitchen, [2, 3, 8])).rejects.toThrow(/duplicate key/);
  });

  it('the state needs an alert level and starts false; what the runtime role may change; never deleted', async () => {
    expect((await own('SELECT below_alert FROM item_kitchen_level WHERE location_id = $1', [id.kitchen])).rows[0].below_alert).toBe(false);
    await expect(app('INSERT INTO item_kitchen_level (item_id, location_id, branch_id, below_alert) VALUES ($1, $2, $3, true)', [id.item, id.kitchen2, 'branch-main']))
      .rejects.toThrow(/permission denied/);
    await app('UPDATE item_kitchen_level SET below_alert = true WHERE location_id = $1', [id.kitchen]);
    await expect(app('UPDATE item_kitchen_level SET alert_qty = NULL WHERE location_id = $1', [id.kitchen])).rejects.toThrow(/item_kitchen_level_state/);
    await app('UPDATE item_kitchen_level SET alert_qty = NULL, below_alert = false, updated_at = clock_timestamp() WHERE location_id = $1', [id.kitchen]);
    for (const [column, value] of [['item_id', id.other], ['location_id', id.kitchen2], ['branch_id', 'branch-b'], ['created_at', new Date()]] as const) {
      await expect(app(`UPDATE item_kitchen_level SET ${column} = $1 WHERE location_id = $2`, [value, id.kitchen])).rejects.toThrow(/permission denied/);
      await expect(own(`UPDATE item_kitchen_level SET ${column} = $1 WHERE location_id = $2`, [value, id.kitchen])).rejects.toThrow(/immutable/);
    }
    for (const sql of ['DELETE FROM item_kitchen_level', 'TRUNCATE item_kitchen_level']) {
      await expect(app(sql)).rejects.toThrow(/permission denied/);
      await expect(own(sql)).rejects.toThrow(/immutable/);
    }
  });

  it('re-run is a no-op; Down refuses with a level, then with a kitchen notification, else removes only its own objects; Up again', async () => {
    const refused = async (pattern: RegExp) => {
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(pattern);
      expect(await exists()).toEqual({ t: true, f: true });
      expect((await own('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name).toBe(NAME);
    };
    await refused(/refused: kitchens have stock levels/); // reorder and max are still set
    await own('UPDATE item_kitchen_level SET reorder_qty = NULL, max_qty = NULL');
    const event = (facts: object, key: string) => own(
      `INSERT INTO outbox_event (id, event_type, home_node, branch_id, entity_type, entity_id, location_id, facts, dedupe_key, actor_id, entity_seq)
       VALUES ($1, 'stock.below_alert', 'main', 'branch-main', 'STOCK_POSITION', $2, $3, $4::jsonb, $5, NULL, nextval('outbox_entity_seq'))`,
      [randomUUID(), id.item, id.kitchen, JSON.stringify(facts), key]);
    // A store notification of 4.1 does not stand in the way.
    await event({ item_id: id.item, item_code: 'X', item_name: 'Cheese' }, `low:${id.item}:1`);
    await event({ item_id: id.item, item_code: 'X', item_name: 'Cheese', kitchen_id: id.kitchen, kitchen_name: 'kitchen' }, `low:${id.item}:${id.kitchen}:1`);
    await refused(/refused: stock-low notifications of kitchens exist/);
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(`DELETE FROM outbox_event WHERE facts ? 'kitchen_name'`);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await exists()).toEqual({ t: false, f: false });
    expect((await own('SELECT count(*)::int AS n FROM item_master')).rows[0].n).toBe(2);
    await runAuthoritativeMigrate(connectionString, schema);
    await runAuthoritativeMigrate(connectionString, schema);
    await applyRuntimeGrants(admin, role, schema);
    expect(await exists()).toEqual({ t: true, f: true });
    await add(id.kitchen, [1, 2, 3]);
  }, 180_000);
});
