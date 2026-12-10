import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { raiseMenuVersion } from '../../src/pos/persistence/menu-version.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

/**
 * POS-1 database backstops (docs/engineering/pos-1-contract.md 2.2, 10.1):
 * the refusals of the migration's checks, keys and triggers, as the runtime
 * role (with the shipped grants) and as the schema owner; and the Down
 * migration (refuses with data, clean on an empty schema, Up again).
 */
const BRANCH = 'branch-main';
const ACTOR = '11111111-1111-4111-8111-111111111111';

describe('POS-1 database guards (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `pos1db_${suffix}`;
  const role = `pos1db_app_${suffix}`;
  const owner = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 3 });
  const id = () => randomUUID();
  const ids = {
    dept: id(), deptOff: id(), cat: id(), farCat: id(), item1: id(), item2: id(), s1: id(), s2: id(), s3: id(),
    deal: id(), dealSize: id(), partFixed: id(), partChoice: id(), group: id(), addon: id(),
  };

  async function tx<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  /** A menu transaction as the service writes it: the version first. */
  const menuTx = (pool: Pool, work: (client: PoolClient) => Promise<unknown>) => tx(pool, async client => {
    await raiseMenuVersion(client, BRANCH);
    await work(client);
  });
  const history = (client: PoolClient, sizeId: string, oldPrice: string | null, newPrice: string, extra = '') => client.query(
    `INSERT INTO menu_price_history (id, branch_id, menu_item_size_id, old_price, new_price, source, actor_id, actor_role${extra ? ', import_batch_id' : ''})
     VALUES ($1, $2, $3, $4, $5, 'SCREEN', $6, 'OWNER'${extra ? `, ${extra}` : ''})`, [id(), BRANCH, sizeId, oldPrice, newPrice, ACTOR]);
  const size = async (client: PoolClient, sizeId: string, itemId: string, name: string, price: string) => {
    await client.query('INSERT INTO menu_item_size (id, branch_id, menu_item_id, name, price) VALUES ($1, $2, $3, $4, $5)', [sizeId, BRANCH, itemId, name, price]);
    await history(client, sizeId, null, price);
  };
  const item = (client: PoolClient, itemId: string, name: string, kind: 'ITEM' | 'DEAL', dept: string | null, cat = ids.cat, branch = BRANCH, code: string | null = null) =>
    client.query('INSERT INTO menu_item (id, branch_id, code, category_id, name, kind, department_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [itemId, branch, code, cat, name, kind, dept]);
  const option = (client: PoolClient, partId: string, sizeId: string) =>
    client.query('INSERT INTO menu_deal_part_option (id, branch_id, deal_part_id, menu_item_size_id) VALUES ($1, $2, $3, $4)', [id(), BRANCH, partId, sizeId]);

  async function refused(pool: Pool, work: (client: PoolClient) => Promise<unknown>, message: RegExp, menu = true) {
    await expect((menu ? menuTx : tx)(pool, work)).rejects.toThrow(message);
  }

  beforeAll(async () => {
    await owner.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await owner.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(owner, role, schema);
    // Happy path as the runtime role, with exactly the shipped grants.
    await menuTx(runtime, async c => {
      await c.query(`INSERT INTO pos_department (id, branch_id, name) VALUES ($1, $3, 'Pizza'), ($2, $3, 'Old grill')`, [ids.dept, ids.deptOff, BRANCH]);
      await c.query(`INSERT INTO menu_category (id, branch_id, name, name_ur) VALUES ($1, $2, 'Pizza', 'پیزا')`, [ids.cat, BRANCH]);
      await item(c, ids.item1, 'Tikka', 'ITEM', ids.dept, ids.cat, BRANCH, 'PZ-01');
      await size(c, ids.s1, ids.item1, 'Medium', '1200');
      await size(c, ids.s2, ids.item1, 'Large', '1650');
      await item(c, ids.item2, 'Pepsi', 'ITEM', ids.dept);
      await size(c, ids.s3, ids.item2, 'Regular', '120');
      await item(c, ids.deal, 'Deal 1', 'DEAL', null);
      await size(c, ids.dealSize, ids.deal, 'Regular', '1500');
      await c.query(`INSERT INTO menu_deal_part (id, branch_id, deal_item_id, label, kind) VALUES ($1, $3, $4, 'Pizza', 'FIXED'), ($2, $3, $4, 'Drink', 'CHOICE')`,
        [ids.partFixed, ids.partChoice, BRANCH, ids.deal]);
      await option(c, ids.partFixed, ids.s1);
      await option(c, ids.partChoice, ids.s2);
      await option(c, ids.partChoice, ids.s3);
      await c.query(`INSERT INTO menu_addon_group (id, branch_id, name) VALUES ($1, $2, 'Extras')`, [ids.group, BRANCH]);
      await c.query(`INSERT INTO menu_addon (id, branch_id, addon_group_id, name, price) VALUES ($1, $2, $3, 'Cheese', 150)`, [ids.addon, BRANCH, ids.group]);
      await c.query(`INSERT INTO menu_price_history (id, branch_id, menu_addon_id, new_price, source, actor_id, actor_role) VALUES ($1, $2, $3, 150, 'SCREEN', $4, 'OWNER')`,
        [id(), BRANCH, ids.addon, ACTOR]);
      await c.query('INSERT INTO menu_item_addon_group (id, branch_id, menu_item_id, addon_group_id) VALUES ($1, $2, $3, $4)', [id(), BRANCH, ids.item1, ids.group]);
      await c.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, after_data)
        VALUES ($1, $2, 'DEPARTMENT', $3, 'CREATE', $4, 'OWNER', 1, '{}')`, [id(), BRANCH, ids.dept, ACTOR]);
      await c.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, $2, 'POS 1')`, [id(), BRANCH]);
      await c.query(`INSERT INTO pos_table (id, branch_id, name) VALUES ($1, $2, 'T1')`, [id(), BRANCH]);
      await c.query(`UPDATE menu_item_size SET price = 1250 WHERE id = $1`, [ids.s1]);
      await history(c, ids.s1, '1200', '1250');
      await c.query(`UPDATE pos_department SET active = false WHERE id = $1`, [ids.deptOff]);
    });
    await tx(runtime, async c => {
      await raiseMenuVersion(c, 'branch-other');
      await c.query(`INSERT INTO menu_category (id, branch_id, name) VALUES ($1, 'branch-other', 'Far')`, [ids.farCat]);
    });
  }, 120_000);
  afterAll(async () => {
    await runtime.end();
    if (schema.includes(suffix)) await owner.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    if (role.includes(suffix)) await owner.query(`DROP OWNED BY ${role}; DROP ROLE IF EXISTS ${role}`);
    await owner.end();
  });

  it('the happy path ran as the runtime role; version raised once per transaction; history and audit stamped by the database', async () => {
    const version = (await owner.query(`SELECT version::text AS v, raised_tx IS NOT NULL AS stamped FROM pos_menu_version WHERE branch_id = $1`, [BRANCH])).rows[0];
    expect(version).toEqual({ v: '1', stamped: true });
    const stamps = (await owner.query('SELECT count(DISTINCT tx_id)::int AS n, bool_and(changed_at IS NOT NULL) AS ok FROM menu_price_history')).rows[0];
    expect(stamps).toEqual({ n: 1, ok: true });
    await tx(runtime, async c => {
      const first = await raiseMenuVersion(c, BRANCH);
      expect(await raiseMenuVersion(c, BRANCH)).toBe(first);
      expect(first).toBe('2');
    });
  });

  it('menu writes without a version raise, or prices without their history row, are refused at COMMIT', async () => {
    await refused(runtime, c => c.query(`INSERT INTO menu_category (id, branch_id, name) VALUES ($1, $2, 'No raise')`, [id(), BRANCH]),
      /must raise the menu version/, false);
    await refused(runtime, c => c.query(`UPDATE pos_department SET name = 'Pizza 2' WHERE id = $1`, [ids.dept]), /must raise the menu version/, false);
    await refused(runtime, c => c.query('INSERT INTO menu_item_size (id, branch_id, menu_item_id, name, price) VALUES ($1, $2, $3, $4, 1)', [id(), BRANCH, ids.item2, 'Big']),
      /must be recorded in menu_price_history/);
    await refused(runtime, c => c.query('UPDATE menu_item_size SET price = 9 WHERE id = $1', [ids.s2]), /must be recorded in menu_price_history/);
    await refused(runtime, async c => { await c.query('UPDATE menu_item_size SET price = 9 WHERE id = $1', [ids.s2]); await history(c, ids.s2, '999', '9'); },
      /must be recorded in menu_price_history/);
    await refused(runtime, c => c.query('UPDATE menu_addon SET price = 9 WHERE id = $1', [ids.addon]), /must be recorded in menu_price_history/);
    // Counters and tables are not menu records: no version needed.
    await tx(runtime, c => c.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, $2, 'POS 2')`, [id(), BRANCH]));
  });

  it('departments by kind, sizes, deals and their parts follow the structure rules', async () => {
    await refused(runtime, async c => { await item(c, id(), 'No dept', 'ITEM', null); }, /menu_item_department_by_kind/);
    await refused(runtime, async c => { const x = id(); await item(c, x, 'Deal dept', 'DEAL', ids.dept); }, /menu_item_department_by_kind/);
    await refused(runtime, async c => { await item(c, id(), 'Sizeless', 'ITEM', ids.dept); }, /needs at least one active size/);
    await refused(runtime, c => size(c, id(), ids.deal, 'Second', '1'), /menu_item_size_one_per_deal/);
    await refused(runtime, c => c.query('UPDATE menu_item_size SET active = false WHERE id = $1', [ids.dealSize]), /menu_item_size_deal_always_active/);
    await refused(runtime, c => c.query('UPDATE menu_item_size SET active = false WHERE id = $1', [ids.s3]), /needs at least one active size/);
    await refused(runtime, c => option(c, ids.partFixed, ids.s3), /fixed deal part needs exactly one active option/);
    await refused(runtime, c => c.query('UPDATE menu_deal_part_option SET active = false WHERE deal_part_id = $1 AND menu_item_size_id = $2', [ids.partChoice, ids.s3]),
      /choice deal part needs at least two active options/);
    await refused(runtime, c => c.query('UPDATE menu_deal_part SET active = false WHERE deal_item_id = $1', [ids.deal]), /needs at least one active part/);
    await refused(runtime, c => option(c, ids.partChoice, ids.dealSize), /menu_deal_part_option_size/);
    await refused(runtime, c => c.query('INSERT INTO menu_item_addon_group (id, branch_id, menu_item_id, addon_group_id) VALUES ($1, $2, $3, $4)',
      [id(), BRANCH, ids.deal, ids.group]), /menu_item_addon_group_item/);
    await refused(runtime, c => c.query(`INSERT INTO menu_deal_part (id, branch_id, deal_item_id, label, kind) VALUES ($1, $2, $3, 'x', 'FIXED')`,
      [id(), BRANCH, ids.item1]), /menu_deal_part_deal/);
    await refused(runtime, async c => { const x = id(); await item(c, x, 'Far cat', 'ITEM', ids.dept, ids.farCat); await size(c, id(), x, 'R', '1'); },
      /menu_item_category_same_branch/);
  });

  it('names, prices and codes: unique ignoring case, trimmed, >= 0, code characters; switched-off records are not newly referenced', async () => {
    await refused(runtime, c => c.query(`INSERT INTO pos_department (id, branch_id, name) VALUES ($1, $2, 'PIZZA')`, [id(), BRANCH]), /pos_department_branch_name(_key)?_unique/);
    await refused(runtime, c => c.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, $2, 'pos 1')`, [id(), BRANCH]), /pos_counter_branch_name(_key)?_unique/, false);
    // Migration 202612130020: ZWNJ / ZWJ / LRM / RLM are ignored by the unique key, wherever they are.
    await refused(runtime, c => c.query(`INSERT INTO pos_department (id, branch_id, name) VALUES ($1, $2, E'Piz\\u200Cza\\u200F')`, [id(), BRANCH]), /pos_department_branch_name_key_unique/);
    await refused(runtime, c => c.query(`INSERT INTO menu_category (id, branch_id, name) VALUES ($1, $2, ' Padded ')`, [id(), BRANCH]), /menu_category_name_check/);
    await refused(runtime, c => size(c, id(), ids.item2, 'Neg', '-1'), /menu_item_size_price_check/);
    await refused(runtime, async c => { const x = id(); await item(c, x, 'Bad code', 'ITEM', ids.dept, ids.cat, BRANCH, 'a b'); await size(c, id(), x, 'R', '1'); },
      /menu_item_code_check/);
    await refused(runtime, async c => { const x = id(); await item(c, x, 'Dup code', 'ITEM', ids.dept, ids.cat, BRANCH, 'pz-01'); await size(c, id(), x, 'R', '1'); },
      /menu_item_branch_code_unique/);
    await refused(runtime, c => c.query('UPDATE menu_item SET department_id = $2 WHERE id = $1', [ids.item1, ids.deptOff]), /needs an active department/);
    await menuTx(runtime, c => c.query('UPDATE menu_item_size SET active = false WHERE id = $1', [ids.s2]));
    await refused(runtime, c => option(c, ids.partFixed, ids.s2), /needs an active size of an active item/);
    await refused(runtime, c => history(c, ids.s1, '1250', '1300', `'${randomUUID()}'`), /menu_price_history_import|violates foreign key/);
    await refused(runtime, c => c.query(`INSERT INTO menu_price_history (id, branch_id, menu_item_size_id, old_price, new_price, source, actor_id, actor_role)
      VALUES ($1, $2, $3, 1250, 1300, 'IMPORT', $4, 'OWNER')`, [id(), BRANCH, ids.s1, ACTOR]), /menu_price_history_import/);
    // Switching a department off is allowed (its items leave the selling menu).
    await menuTx(runtime, c => c.query('UPDATE pos_department SET active = false WHERE id = $1', [ids.dept]));
    await menuTx(runtime, c => c.query('UPDATE pos_department SET active = true WHERE id = $1', [ids.dept]));
  });

  it('fixed columns, stamped columns and history: refused by grant for the runtime role and by trigger for the schema owner', async () => {
    for (const statement of [
      `UPDATE menu_item SET kind = 'DEAL' WHERE id = '${ids.item1}'`,
      `UPDATE menu_item SET updated_at = now() WHERE id = '${ids.item1}'`,
      // (`available` has had its UPDATE grant since POS-2: menu.availability, pos-2-contract.md 2.3.)
      `UPDATE menu_item_size SET menu_item_id = '${ids.item2}' WHERE id = '${ids.s1}'`,
      `UPDATE menu_price_history SET changed_at = now()`,
      `UPDATE menu_audit SET after_data = '{}'`,
      `DELETE FROM pos_department WHERE id = '${ids.deptOff}'`,
      `DELETE FROM menu_audit`,
      `UPDATE pos_menu_version SET raised_tx = pg_current_xact_id()`,
    ]) {
      await expect(menuTx(runtime, c => c.query(statement)), statement).rejects.toThrow(/permission denied/);
    }
    await refused(owner, c => c.query(`UPDATE menu_item SET kind = 'DEAL' WHERE id = $1`, [ids.item1]), /kind of menu_item is fixed/);
    await refused(owner, c => c.query('UPDATE menu_item_size SET menu_item_id = $2 WHERE id = $1', [ids.s1, ids.item2]), /menu_item_id of menu_item_size is fixed/);
    await refused(owner, c => c.query('UPDATE pos_counter SET branch_id = $1', ['x']), /branch_id of pos_counter is fixed/, false);
    for (const table of ['pos_department', 'pos_counter', 'pos_table', 'menu_category', 'menu_item', 'menu_item_size', 'menu_addon_group', 'menu_addon',
      'menu_item_addon_group', 'menu_deal_part', 'menu_deal_part_option', 'menu_price_history', 'menu_audit', 'pos_menu_version']) {
      await expect(tx(owner, c => c.query(`DELETE FROM ${table}`)), table).rejects.toThrow(/never deleted/);
      await expect(tx(owner, c => c.query(`TRUNCATE ${table} CASCADE`)), table).rejects.toThrow(/never deleted/);
    }
    for (const table of ['menu_price_history', 'menu_audit']) {
      await expect(tx(owner, c => c.query(`UPDATE ${table} SET branch_id = branch_id`)), table).rejects.toThrow(/never changed/);
    }
    await expect(tx(owner, c => c.query('UPDATE pos_menu_version SET version = version - 1'))).rejects.toThrow(/only grows/);
    // updated_at is stamped by the guard, whatever the owner writes.
    const stamped = await tx(owner, async c => {
      await raiseMenuVersion(c, BRANCH);
      return (await c.query(`UPDATE menu_category SET updated_at = '2000-01-01', sort_order = 5 WHERE id = $1 RETURNING updated_at`, [ids.cat])).rows[0].updated_at as Date;
    });
    expect(stamped.getFullYear()).toBeGreaterThan(2000);
    // The MENU data change type exists.
    expect((await owner.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'data_change_entity_type_check'
      AND conrelid = 'data_change'::regclass`)).rows[0].d).toContain("'MENU'");
  });

  it('Down: refused while POS data exists (nothing changes); on an empty schema it removes every POS object; Up applies again', async () => {
    // This schema holds data.
    await runAuthoritativeMigrateDownTo(connectionString, schema, '202612120010_pos_menu_setup').catch(() => undefined);
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of POS-1 refused/);
    expect((await owner.query('SELECT count(*)::int AS n FROM pos_department')).rows[0].n).toBe(2);

    const empty = `pos1down_${suffix}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${empty}`, max: 1 });
    try {
      await admin.query(`CREATE SCHEMA ${empty}`);
      await runAuthoritativeMigrate(connectionString, empty);
      await runAuthoritativeMigrateDownTo(connectionString, empty, '202612120010_pos_menu_setup');
      // A per-user override of a POS-1 code also blocks the Down.
      const owner2 = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
        VALUES ($1, 'down.owner', 'Down', 'OWNER', 'b', $2, false)`, [owner2, await hashPassword('down-password-1')]);
      await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'menu.view', 'GRANT', $1)`, [owner2]);
      await expect(runAuthoritativeMigrateDown(connectionString, empty)).rejects.toThrow(/per-user overrides of POS-1 permissions/);
      await admin.query(`DELETE FROM user_permission_override WHERE user_id = $1`, [owner2]);
      await runAuthoritativeMigrateDown(connectionString, empty);
      const left = (await admin.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND (c.relname LIKE 'pos\\_%' OR c.relname LIKE 'menu\\_%')`, [empty])).rows[0].n;
      expect(left).toBe(0);
      const functions = (await admin.query(`SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname LIKE 'pos\\_%'`, [empty])).rows[0].n;
      expect(functions).toBe(0);
      expect((await admin.query(`SELECT count(*)::int AS n FROM role_permission WHERE permission_code IN ('menu.view', 'menu.manage', 'menu.price', 'pos.setup')`)).rows[0].n).toBe(0);
      expect((await admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'data_change_entity_type_check'
        AND conrelid = 'data_change'::regclass`)).rows[0].d).not.toContain("'MENU'");
      await runAuthoritativeMigrate(connectionString, empty);
      // POS-1's three menu codes and POS-2's menu.availability (Up applies every migration again).
      expect((await admin.query(`SELECT count(*)::int AS n FROM role_permission WHERE role = 'MANAGER' AND permission_code LIKE 'menu.%'`)).rows[0].n).toBe(4);
    } finally {
      if (empty.includes(suffix)) await admin.query(`DROP SCHEMA IF EXISTS ${empty} CASCADE`);
      await admin.end();
    }
  }, 120_000);
});
