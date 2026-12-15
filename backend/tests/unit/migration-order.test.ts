import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every migration: the directory is ordered as node-pg-migrate reads it (by the
 * numeric prefix), prefixes are unique, and no script, test or deploy file
 * switches the order check off. (Moved here from the removed PUR-1 tests.)
 */
const MIGRATIONS = resolve('migrations');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('migration order', () => {
  it('names sort the same as their numeric prefixes, every prefix is unique, the purchaser removal follows PUR-2 and POS-6', () => {
    const names = readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql'));
    const prefix = (name: string) => BigInt(name.split('_')[0]!);
    const byName = [...names].sort();
    const byNumber = [...names].sort((a, b) => (prefix(a) < prefix(b) ? -1 : prefix(a) > prefix(b) ? 1 : 0));
    expect(byName).toEqual(byNumber);
    expect(new Set(names.map(prefix)).size).toBe(names.length);
    expect(names.every(name => /^\d{12}_[a-z0-9_]+\.sql$/.test(name))).toBe(true);
    expect(byName.indexOf('202612220010_remove_purchaser.sql')).toBeGreaterThan(byName.indexOf('202612190010_purchaser_pur2.sql'));
    expect(byName.indexOf('202612220010_remove_purchaser.sql')).toBeGreaterThan(byName.indexOf('202612210010_inventory_stock_from_sales.sql'));
  });

  it('no script, test, package file or deploy script turns the order check off', () => {
    const flag = ['--check-order', 'false'].join(' ');
    const option = ['checkOrder', ': false'].join('');
    const roots = ['scripts', 'tests', 'src'].map(dir => resolve(dir));
    const candidates = [...roots.flatMap(files), resolve('package.json'), ...files(resolve('../deploy'))];
    const offenders = candidates.filter(path => {
      const text = readFileSync(path, 'utf8');
      return text.includes(flag) || text.includes(option);
    });
    expect(offenders).toEqual([]);
  });
});
