import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATION_SEEDED_BRANDS, MIGRATION_SEEDED_UNITS } from '../../src/data-import/demo-load.js';

const MIGRATIONS = resolve('migrations');

/** Every name the Up part of the migrations inserts into `table` (column `name`), in file order. */
function seededNames(table: string): string[] {
  const names: string[] = [];
  for (const file of readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql')).sort()) {
    const up = readFileSync(join(MIGRATIONS, file), 'utf8').split(/^-- Down Migration/m)[0] ?? '';
    const pattern = new RegExp(`INSERT INTO ${table}\\s*\\(([^)]*)\\)\\s*VALUES([\\s\\S]*?);`, 'gi');
    for (const match of up.matchAll(pattern)) {
      const columns = (match[1] ?? '').split(',').map(column => column.trim());
      const nameIndex = columns.indexOf('name');
      expect(nameIndex, `${file}: ${table} insert without a name column`).toBeGreaterThanOrEqual(0);
      for (const tuple of (match[2] ?? '').matchAll(/\(([^)]*)\)/g)) {
        const values = [...(tuple[1] ?? '').matchAll(/'((?:[^']|'')*)'/g)].map(value => (value[1] ?? '').replaceAll("''", "'"));
        names.push(values[nameIndex] ?? '');
      }
    }
  }
  return names;
}

describe('demo-load guard: units and brands the migrations seed', () => {
  it('MIGRATION_SEEDED_UNITS is exactly what the migrations insert into uom_master', () => {
    expect([...MIGRATION_SEEDED_UNITS].sort()).toEqual(seededNames('uom_master').sort());
  });

  it('MIGRATION_SEEDED_BRANDS is exactly what the migrations insert into brand_master', () => {
    expect([...MIGRATION_SEEDED_BRANDS].sort()).toEqual(seededNames('brand_master').sort());
  });

  it('no migration renames a unit or brand (the seeded names stay as listed)', () => {
    for (const file of readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql'))) {
      const up = readFileSync(join(MIGRATIONS, file), 'utf8').split(/^-- Down Migration/m)[0] ?? '';
      expect(up, file).not.toMatch(/UPDATE\s+(uom_master|brand_master)\b/i);
    }
  });
});
