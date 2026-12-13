import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * PUR-1 (pur-1-contract.md 2.2, 14.1 item 3; review MAJOR-4): the migration
 * directory is ordered as node-pg-migrate reads it (by the numeric prefix),
 * PUR-1's 202612170010 comes after every earlier slice, and no script, test
 * or deploy file switches the order check off.
 */
const MIGRATIONS = resolve('migrations');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('migration order (14.1 item 3)', () => {
  it('names sort the same as their numeric prefixes, every prefix is unique, PUR-1 follows POS-3', () => {
    const names = readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql'));
    const prefix = (name: string) => BigInt(name.split('_')[0]!);
    const byName = [...names].sort();
    const byNumber = [...names].sort((a, b) => (prefix(a) < prefix(b) ? -1 : prefix(a) > prefix(b) ? 1 : 0));
    expect(byName).toEqual(byNumber);
    expect(new Set(names.map(prefix)).size).toBe(names.length);
    expect(names.every(name => /^\d{12}_[a-z0-9_]+\.sql$/.test(name))).toBe(true);
    const pur1 = byName.indexOf('202612170010_purchaser_pur1.sql');
    expect(pur1).toBeGreaterThan(byName.indexOf('202612140010_pos_bills_payments_shifts.sql'));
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
