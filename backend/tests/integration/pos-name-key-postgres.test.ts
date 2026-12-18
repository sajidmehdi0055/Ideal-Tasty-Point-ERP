import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nameKey } from '../../src/pos/domain/schemas.js';
import { raiseMenuVersion } from '../../src/pos/persistence/menu-version.js';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Review fixes S-MINOR-1 and MINOR-5 (pos-2-contract.md 20): pos_name_key()
 * equals the API's nameKey(); migration 202612130020 refuses existing
 * look-alike names with a message naming them, the pre-update check of
 * update.ps1 lists the same clashes, and the program runs (renames included)
 * with 202612130005 applied and 202612130020 refused.
 */
const h = createHarness('pos2namekey');
const MARKERS = /-- check:pos-name-key:begin\n([\s\S]*?)\n-- check:pos-name-key:end/;
const embedded = (file: string) => readFileSync(file, 'utf8').match(MARKERS)![1]!.trim().replace(/;$/, '').trim();

beforeAll(h.setUp, 60_000);
afterAll(h.tearDown);

describe('pos_name_key (migration 202612140005, POS-3 C-a / C-b) equals nameKey() of the API', () => {
  it('for every default-ignorable, format (Cf) and space (Zs) code point, U+2800, the class boundaries, and NFC / case / Urdu samples', async () => {
    const samples: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      if (/[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zs}\u2800]/u.test(c)) {
        samples.push(`Gri${c}ll`, ` ${c}Grill  Pizza${c} `);
        // The class boundaries: the code points just outside each run.
        for (const n of [cp - 1, cp + 1]) if (n >= 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff)) samples.push(`a${String.fromCodePoint(n)}b`);
      }
    }
    expect(samples.length).toBeGreaterThan(8000);
    samples.push('Grill\u00a0\u00a0Pizza', 'Grill \u3000 Pizza', '\u2800Grill\u2800', 'A\u0600\u06ddB', '\u{110bd}x\u{e0001}');
    samples.push('Café', 'Café', 'CAFÉ', '⠀', 'Grill⠀', 'e͏́',
      'کران‌چی', 'پِیزا۔', 'برگر، ٹکا');
    const rows = (await h.admin.query<{ k: string }>('SELECT pos_name_key(x) AS k FROM unnest($1::text[]) WITH ORDINALITY AS t(x, i) ORDER BY i', [samples])).rows;
    const mismatches = samples.filter((value, i) => rows[i]!.k !== nameKey(value)).map(value => JSON.stringify(value));
    expect(mismatches).toEqual([]);
    expect(nameKey('Gri­ll')).toBe('grill');
    expect(nameKey('Café')).toBe(nameKey('Café'));
  });

  it('C-a / C-b: space characters, runs of spaces and format characters make one key', async () => {
    const rows = (await h.admin.query<{ k: string }>(`SELECT pos_name_key(x) AS k FROM unnest($1::text[]) WITH ORDINALITY AS t(x, i) ORDER BY i`,
      [['Grill Pizza', 'Grill\u00a0Pizza', 'Grill  Pizza', ' GRILL\u3000PIZZA ', 'Grill\u2800Pizza', 'Grill\u0600 Pizza', 'Grill\ufff9 Pizza']])).rows;
    expect(new Set(rows.map(r => r.k))).toEqual(new Set(['grill pizza']));
  });

  it('the pre-update check and migration 202612140005 hold the same query (the newest key); every name-key file is ASCII only', () => {
    expect(embedded('scripts/pre-update-check.sql')).toBe(embedded('migrations/202612140005_pos_name_key_spaces.sql'));
    for (const file of ['scripts/pre-update-check.sql', 'migrations/202612130020_pos_name_key_unique.sql', 'migrations/202612130005_pos_name_key_function.sql',
      'migrations/202612140005_pos_name_key_spaces.sql']) {
      expect(/[^\x00-\x7f]/.test(readFileSync(file, 'utf8')), `${file} is ASCII only`).toBe(false);
    }
  });
});

describe('look-alike names already in the database (MINOR-5)', () => {
  it('202612130020 refuses naming the clashes; the program runs and renames work; after the rename it applies', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    await runAuthoritativeMigrateDownTo(connectionString, h.schema, '202612130010_pos_orders_kds');
    const indexes = async () => Number((await h.admin.query(
      `SELECT count(*) AS n FROM pg_indexes WHERE schemaname = $1 AND indexname LIKE '%name_key_unique'`, [h.schema])).rows[0].n);
    expect(await indexes()).toBe(0);

    // Old data written before the rule: look-alike names (as a POS-1 database could hold them).
    const base = uniq('Grill');
    // Departments as old rows (SQL): since RCP-1 the department queries name pos_department.stock_location_id, which this old schema lacks.
    const grill = { id: randomUUID(), name: base };
    const other = { id: randomUUID() };
    const cat = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: 'Café' })).json();
    const cat2 = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: 'Cafe second' })).json();
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await raiseMenuVersion(client, BRANCH);
      await client.query('INSERT INTO pos_department (id, branch_id, name) VALUES ($1, $3, $4), ($2, $3, $5)', [grill.id, other.id, BRANCH, base, `${base} x`]);
      await client.query('UPDATE pos_department SET name = $2 WHERE id = $1', [other.id, `${base.slice(0, 3)}­${base.slice(3)}`]);
      await client.query('UPDATE menu_category SET name = $2 WHERE id = $1', [cat2.id, 'Café']);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const expected = [
      `menu_category (Menu categories): "Caf<U+00E9>" and "Cafe<U+0301>"`,
      `pos_department (Departments): "${base.slice(0, 3)}<U+00AD>${base.slice(3)}" and "${base}"`,
    ];
    const listed = (await h.admin.query<{ clash: string }>(embedded('scripts/pre-update-check.sql'))).rows.map(row => row.clash);
    expect(listed).toEqual(expected);

    const before = (await h.admin.query('SELECT count(*)::int AS n FROM pgmigrations')).rows[0].n;
    const refusal = await runAuthoritativeMigrate(connectionString, h.schema).then(() => null, (error: Error & { stderr?: string }) => `${error.message}\n${error.stderr ?? ''}`);
    expect(refusal).not.toBeNull();
    for (const line of expected) expect(refusal).toContain(line);
    expect(refusal).toContain('Open POS setup, rename one of them, then run the update again.');
    expect((await h.admin.query('SELECT count(*)::int AS n FROM pgmigrations')).rows[0].n).toBe(before);
    expect(await indexes()).toBe(0);

    // The program works on this database: lists, a look-alike is still refused by the service, renames go through.
    // (Categories: the POS-1 queries are unchanged; department queries need the RCP-1 column, so departments are renamed as SQL here.)
    expect((await h.call('Owner', 'GET', '/api/pos/menu/categories')).statusCode).toBe(200);
    const dup = await h.call('Owner', 'POST', '/api/pos/menu/categories', { name: `${cat.name}\u200c` });
    expect([dup.statusCode, dup.json().error]).toEqual([409, 'DUPLICATE_MENU_CATEGORY_NAME']);
    const toLookAlike = await h.call('Owner', 'PATCH', `/api/pos/menu/categories/${cat2.id}`, { name: cat.name.toUpperCase() });
    expect([toLookAlike.statusCode, toLookAlike.json().error]).toEqual([409, 'DUPLICATE_MENU_CATEGORY_NAME']);
    const rename = await h.admin.connect();
    try {
      await rename.query('BEGIN');
      await raiseMenuVersion(rename, BRANCH);
      await rename.query('UPDATE pos_department SET name = $2 WHERE id = $1', [other.id, `${base} Hall`]);
      await rename.query('COMMIT');
    } finally {
      rename.release();
    }
    await h.ok('Owner', 'PATCH', `/api/pos/menu/categories/${cat2.id}`, { name: 'Cafe Two' });
    expect(cat.name).toBe('Café');

    expect((await h.admin.query(embedded('scripts/pre-update-check.sql'))).rows).toEqual([]);
    await runAuthoritativeMigrate(connectionString, h.schema);
    // The eight POS-1 name indexes, since POS-3 pos_payment_method_name_key_unique, since POS-4 the area and rider ones (16 item 6),
    // since Mahir 1.4 the waiter one, since Mahir 1.5 the ready-note one.
    expect(await indexes()).toBe(13);
    expect(grill.name).toBe(base);
  }, 120_000);
});

describe('C-a / C-b look-alikes already in the database (202612140005 refuses them, first migration of the update)', () => {
  it('names that differ only in space characters or U+2800 make 202612140005 refuse, naming them; no migration is applied; after a rename it applies', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    await runAuthoritativeMigrateDownTo(connectionString, h.schema, '202612140005_pos_name_key_spaces');
    await runAuthoritativeMigrateDownTo(connectionString, h.schema, '202612130020_pos_name_key_unique');
    // With the 202612130020 key, NBSP and U+2800 are different names (U+2800 written as old rows could hold it).
    const base = uniq('Tikka');
    const first = (await h.ok('Owner', 'POST', '/api/pos/tables', { name: `${base} Hall` })).json();
    const second = (await h.ok('Owner', 'POST', '/api/pos/tables', { name: `${base} Room` })).json();
    await h.admin.query('UPDATE pos_table SET name = $2 WHERE id = $1', [second.id, `${base} Hall`]);
    const third = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: `${base} Desk` })).json();
    const fourth = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: `${base} Front` })).json();
    await h.admin.query('UPDATE pos_counter SET name = $2 WHERE id = $1', [fourth.id, `${base}⠀Desk`]);
    const expected = [
      `pos_counter (Counters): "${base} Desk" and "${base}<U+2800>Desk"`,
      `pos_table (Tables): "${base} Hall" and "${base}<U+00A0>Hall"`,
    ];
    expect((await h.admin.query<{ clash: string }>(embedded('scripts/pre-update-check.sql'))).rows.map(r => r.clash)).toEqual(expected);
    const before = (await h.admin.query('SELECT count(*)::int AS n FROM pgmigrations')).rows[0].n;
    const refusal = await runAuthoritativeMigrate(connectionString, h.schema).then(() => null, (error: Error & { stderr?: string }) => `${error.message}\n${error.stderr ?? ''}`);
    expect(refusal).not.toBeNull();
    for (const line of expected) expect(refusal).toContain(line);
    expect((await h.admin.query('SELECT count(*)::int AS n FROM pgmigrations')).rows[0].n).toBe(before);
    await h.admin.query('UPDATE pos_table SET name = $2 WHERE id = $1', [second.id, `${base} Room`]);
    await h.admin.query('UPDATE pos_counter SET name = $2 WHERE id = $1', [fourth.id, `${base} Front`]);
    expect((await h.admin.query(embedded('scripts/pre-update-check.sql'))).rows).toEqual([]);
    await runAuthoritativeMigrate(connectionString, h.schema);
    // The new key holds: the look-alike is refused by the service and by the index.
    const dup = await h.call('Owner', 'POST', '/api/pos/tables', { name: `${base}　　HALL` });
    expect([dup.statusCode, dup.json().error]).toEqual([409, 'DUPLICATE_TABLE_NAME']);
    await expect(h.admin.query('UPDATE pos_table SET name = $2 WHERE id = $1', [second.id, `${base}  Hall`])).rejects.toThrow(/pos_table_branch_name_key_unique/);
    void first; void third;
  }, 180_000);
});
