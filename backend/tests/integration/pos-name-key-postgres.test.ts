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

describe('pos_name_key (migration 202612130005) equals nameKey() of the API', () => {
  it('for every default-ignorable code point and for NFC / case / Urdu samples', async () => {
    const samples: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      if (/\p{Default_Ignorable_Code_Point}/u.test(c)) samples.push(`Gri${c}ll`);
    }
    expect(samples.length).toBeGreaterThan(4000);
    samples.push('Café', 'Café', 'CAFÉ', '⠀', 'Grill⠀', 'e͏́',
      'کران‌چی', 'پِیزا۔', 'برگر، ٹکا');
    const rows = (await h.admin.query<{ k: string }>('SELECT pos_name_key(x) AS k FROM unnest($1::text[]) WITH ORDINALITY AS t(x, i) ORDER BY i', [samples])).rows;
    const mismatches = samples.filter((value, i) => rows[i]!.k !== nameKey(value)).map(value => JSON.stringify(value));
    expect(mismatches).toEqual([]);
    expect(nameKey('Gri­ll')).toBe('grill');
    expect(nameKey('Café')).toBe(nameKey('Café'));
  });

  it('the pre-update check and migration 202612130020 hold the same query', () => {
    expect(embedded('scripts/pre-update-check.sql')).toBe(embedded('migrations/202612130020_pos_name_key_unique.sql'));
    for (const file of ['scripts/pre-update-check.sql', 'migrations/202612130020_pos_name_key_unique.sql', 'migrations/202612130005_pos_name_key_function.sql']) {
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
    const grill = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: base })).json();
    const other = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: `${base} x` })).json();
    const cat = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: 'Café' })).json();
    const cat2 = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: 'Cafe second' })).json();
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await raiseMenuVersion(client, BRANCH);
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
    expect((await h.call('Owner', 'GET', '/api/pos/departments')).statusCode).toBe(200);
    const dup = await h.call('Owner', 'POST', '/api/pos/departments', { name: `${base}‌` });
    expect([dup.statusCode, dup.json().error]).toEqual([409, 'DUPLICATE_DEPARTMENT_NAME']);
    const toLookAlike = await h.call('Owner', 'PATCH', `/api/pos/departments/${other.id}`, { name: base.toUpperCase() });
    expect([toLookAlike.statusCode, toLookAlike.json().error]).toEqual([409, 'DUPLICATE_DEPARTMENT_NAME']);
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${other.id}`, { name: `${base} Hall` });
    await h.ok('Owner', 'PATCH', `/api/pos/menu/categories/${cat2.id}`, { name: 'Cafe Two' });
    expect(cat.name).toBe('Café');

    expect((await h.admin.query(embedded('scripts/pre-update-check.sql'))).rows).toEqual([]);
    await runAuthoritativeMigrate(connectionString, h.schema);
    expect(await indexes()).toBe(8);
    expect(grill.name).toBe(base);
  }, 120_000);
});
