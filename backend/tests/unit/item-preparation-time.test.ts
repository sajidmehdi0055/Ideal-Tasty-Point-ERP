import { describe, expect, it } from 'vitest';
import { bulkSaveSchema, summarize } from '../../src/pos/domain/bulk-edit.js';
import { describeAudit, overlappingBulk, undoPatch } from '../../src/pos/domain/menu-changes.js';
import { createMenuItemSchema, itemPatchSchema } from '../../src/pos/domain/schemas.js';

/** docs/engineering/item-preparation-time-contract.md 4 without a database: what the item, bulk and audit shapes take. */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = { kind: 'ITEM', name: 'Pizza', category_id: id(1), department_id: id(2), price: '100' };
const deal = { kind: 'DEAL', name: 'Deal', category_id: id(1), price: '100', parts: [{ label: 'A', quantity: 1, kind: 'FIXED', option_size_ids: [id(3)] }] };
const BAD = [0, -1, 241, 2.5, '20', '', true, Number.NaN];

describe('prep_minutes on an item', () => {
  it('create and edit: 1 to 240, null or absent; anything else is refused', () => {
    for (const good of [1, 240, null]) {
      expect(createMenuItemSchema.parse({ ...item, prep_minutes: good })).toMatchObject({ prep_minutes: good });
      expect(itemPatchSchema.parse({ prep_minutes: good })).toEqual({ prep_minutes: good });
    }
    expect(createMenuItemSchema.parse(item)).not.toHaveProperty('prep_minutes');
    for (const bad of BAD) {
      expect([bad, createMenuItemSchema.safeParse({ ...item, prep_minutes: bad }).success]).toEqual([bad, false]);
      expect([bad, itemPatchSchema.safeParse({ prep_minutes: bad }).success]).toEqual([bad, false]);
    }
  });

  it('a new deal does not take the key, also not as null', () => {
    expect(createMenuItemSchema.safeParse(deal).success).toBe(true);
    for (const value of [20, null]) expect(createMenuItemSchema.safeParse({ ...deal, prep_minutes: value }).success).toBe(false);
  });
});

describe('a bulk cell', () => {
  const cell = (extra: object = {}) => ({ target: 'ITEM', id: id(1), field: 'prep_minutes', expected: null, value: 20, ...extra });
  const takes = (extra: object) => bulkSaveSchema.safeParse({ cells: [cell(extra)] }).success;

  it('expected and value are minutes or null', () => {
    for (const extra of [{}, { expected: 1, value: 240 }, { expected: 15, value: null }]) expect([extra, takes(extra)]).toEqual([extra, true]);
    for (const bad of BAD) {
      expect([bad, takes({ value: bad })]).toEqual([bad, false]);
      expect([bad, takes({ expected: bad })]).toEqual([bad, false]);
    }
    expect(takes({ target: 'SIZE' })).toBe(false);
  });

  it('a number stays refused for every other field', () => {
    for (const other of [{ field: 'name', expected: 5, value: 'A' }, { field: 'name', expected: 'A', value: 5 }, { field: 'code', expected: 5, value: null },
      { field: 'active', expected: 1, value: true }, { target: 'SIZE', field: 'price', expected: 500, value: '550' }, { target: 'SIZE', field: 'name', expected: 5, value: 'A' }]) {
      expect([other, takes(other)]).toEqual([other, false]);
    }
  });

  it('is counted on its own', () => {
    expect(summarize([{ field: 'prep_minutes' }, { field: 'prep_minutes' }, { field: 'name' }])).toMatchObject({ prep_times: 2, names: 1, prices: 0 });
  });
});

describe('the "Menu changes" list', () => {
  it('shows old and new and can be undone; an older row without the key shows nothing of it', () => {
    const row = (before: object, after: object) => describeAudit({ entity_type: 'ITEM', action: 'UPDATE', before, after });
    const change = row({ name: 'A', prep_minutes: null }, { name: 'A', prep_minutes: 20 });
    expect(change).toEqual({ changes: [{ field: 'prep_minutes', old: null, new: 20 }], count: null, group: 'ITEM', reason: null });
    expect(undoPatch(change.changes)).toEqual({ prep_minutes: null });
    expect(row({ name: 'A' }, { name: 'B' }).changes.map(x => x.field)).toEqual(['name']);
    // A later bulk save of the same item's time is a newer change of that field.
    expect(overlappingBulk('ITEM', id(1), ['prep_minutes'], [{ cells: [{ target: 'ITEM', id: id(1), field: 'prep_minutes', value: 30 }] }])).toEqual(['prep_minutes']);
  });
});
